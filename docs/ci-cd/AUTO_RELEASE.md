# 自動リリース機能

Git Flow戦略に基づく、developブランチからmainブランチへの自動リリースPR作成・リリース管理機能。

## 🔄 ワークフロー概要

### 1. develop → main 自動PR作成 (e2e-develop.yml の create-release-pr ジョブ)

> 2026-11-09 に旧 `auto-release-pr.yml`（develop への push で発火）を削除し、
> **develop のデプロイに対する E2E が通ったときだけ**リリース PR を作る形に一本化した。
> 以下の「auto-release-pr.yml」の節は、同じ処理を e2e-develop.yml に移したものとして読むこと。

**トリガー**: develop の Vercel デプロイ完了 → E2E 成功
**機能**: mainブランチへのリリースPRを自動作成・更新

```mermaid
graph LR
    A[Feature PR] -->|Merge| B[develop branch]
    B -->|Vercel deploy| C[E2E Develop Tests]
    C -->|pass| D[main branch PR]
    D -->|24h soak + all checks green| E[main branch]
    E -->|Vercel deploy| F[Production Smoke]
```

### 1.5 リリース PR の自動マージ (release-auto-merge.yml)

リリース PR は、条件を満たすと自動でマージされる。判定は
`.github/scripts/release-auto-merge.sh`（GitHub を読むだけ）、マージ・コメントは workflow が行う。

**マージの条件（すべて）:**

- PR の head SHA のチェックがすべて green（CodeQL・Vercel 等を含む）。`Terraform Cloud/*` の
  status だけは無視する（HCP Terraform を止めている間は赤・欠落になるため）
- `e2e-develop` と `release / build-and-test` が、その SHA で成功している
  （main..develop が python 関連のパスに触れるときは `python / lint + security` も）
- develop の先頭コミットの committer date が 24 時間以上前（`SOAK_HOURS`）。
  develop に新しいマージが入ると head が変わり、時計は自然にリセットされる。時間帯の制限は無い
- `mergeable == MERGEABLE`。`mergeStateStatus` は見ない（無視した Terraform Cloud の status が
  赤だと UNSTABLE になり、実際の問題と区別できないため）

マージは `gh pr merge --merge --match-head-commit <判定した SHA>`（main の ruleset は
通常のマージコミットのみ。squash 不可）。

**手動マージのまま（自動では絶対にマージしない。PR に理由を 1 回だけコメント）:**

- **draft の PR**: これが「止めておく」スイッチ（ラベルは Terraform 管理で、HCP Terraform を
  止めている間は追加できないため使わない）。Ready for review に戻すと自動で再開する
  （`pull_request: ready_for_review` で `kick` ジョブが判定ジョブを dispatch する）
- `terraform/`・`supabase/`・`.github/workflows/`・`*.sql` に差分がある。DB の SQL は本番に手で
  適用するため、スキーマを先に更新してからマージする。workflow の変更は、`GITHUB_TOKEN` が
  workflow ファイルを含むマージを拒否する可能性（未検証）と、CI 自体の変更は人が見るべきという理由
- 変更ファイルが 100 を超える
- 必須チェックが、head コミットから 6 時間（`PENDING_TIMEOUT_HOURS`）経っても揃わない
  （head ごとに 1 回コメント）

**トリガーと再試行:** 実際に起動するのは次のもの。

- `workflow_run`: **E2E Develop Tests** と **CodeQL** の完了。Release / Python は
  `GITHUB_TOKEN` の dispatch で起動する run で `workflow_run` を起動しないため、対象にしていない
- `retry-later`: soak 待ち・チェック待ち（必須チェック未到着を含む）のとき、待ってから
  workflow を起動し直す（soak は残り時間、チェック待ちは 10 分。1 回の待機は最大 1 時間）。
  E2E の完了直後は Release / Python がまだ走っているので、この再起動で判定が続く。
  チェックの失敗・コンフリクト・手動マージの対象は再試行しない。判定スクリプト自体が失敗したときは
  警告を出して 10 分後にやり直す
- `pull_request: ready_for_review`: draft 解除用。判定は `pull_request` 起動の run の中では
  しない（その run 自身が PR のチェックに載り、自分を待って詰まるため。スクリプトでも
  `Release Auto Merge` のチェックは無視する）
- `workflow_dispatch`: 手動実行。`schedule` は当てにしない

**マージ後:** `gh pr merge` が失敗したら PR に 1 回コメントして再試行しない。成功したら、
`GITHUB_TOKEN` のマージは push 起動の workflow を起動しないので、release.yml を
`--ref main -f create_release=true -f expected_sha=<マージコミット>` で dispatch する
（失敗したら `::error::` と PR コメントで、手動実行を促す）。

**受け入れているリスク:** 本番反映に人の確認が入らなくなる。歯止めは、Dependabot の 7 日ルール、
24 時間の soak、draft スイッチ、差分による手動化（workflow・terraform・SQL）。

**マージ後の確認 (production-smoke.yml):** Vercel の Production デプロイ（`deployment_status`）の後、
`https://napoleon-game.vercel.app/` が 200 を返すかリトライ付きで確認する。デプロイ失敗または 200 に
ならないときは Issue（`Production smoke check failed`）を作る（同名の open な Issue があれば作らない）。
Supabase は確認しない（トップページは使わない）。

### 2. main ブランチリリース (release.yml の create-release ジョブ)

**トリガー**: mainブランチへのpush時（手動マージ）、または release-auto-merge.yml が自動マージ後に
`workflow_dispatch`（`--ref main`、`create_release=true`、`expected_sha=<マージコミット>`）で起こしたとき
（`GITHUB_TOKEN` のマージは push 起動の workflow を起動しないため）。`create_release` が false の
dispatch（e2e-develop.yml が develop に対して起こすもの等）ではタグを作らない。
タグ作成前に `release-guard` が、`expected_sha` と起動コミットの不一致（失敗）と、
同じコミットに `v*` タグが既にある場合（スキップ。push と dispatch の二重実行防止）を判定する
**機能**: 自動タグ作成・GitHubリリース・リリースノート生成

## 📋 機能詳細

### e2e-develop.yml の create-release-pr（旧 auto-release-pr.yml）

#### 実行タイミング

- developブランチに新しいコミットがpushされた時
- feature/xxx ブランチがdevelopにマージされた時

#### 実行内容

1. **既存PR確認**
   - develop → main の既存PR有無を確認
   - 既存PR有り: 更新, 無し: 新規作成

2. **変更履歴分析**
   - mainブランチとの差分を分析
   - ファイル種別分類（ソースコード・テスト・設定・ドキュメント）
   - コミット履歴の整理

3. **リリースPR作成**

   ```yaml
   Title: 🚀 Release 2025.08.24
   Body:
     - 📝 Changes Summary (コミット一覧)
     - 📁 Files Changed (ファイル分類)
     - ✅ Release Checklist
   ```

4. **PR更新機能**
   - 既存PRがある場合は説明を更新
   - 更新コメントを自動追加

#### 生成される情報

**リリースノート内容**:

- **Changes Summary**: コミットメッセージ一覧
- **Files Changed**: 変更ファイル分類・集計
- **Release Checklist**: リリース前確認項目
- **Technical Details**: 変更統計情報

### release.yml（create-release ジョブ）

#### 実行タイミング

- mainブランチにコミットがpushされた時（手動マージ）、または自動マージ後の dispatch（上記）で、同じワークフローの `build-and-test` ジョブが成功した後

#### 実行内容

1. **バージョンタグ生成**
   - 日付ベースのセマンティックバージョン (`v2025.08.24`)
   - 同日複数リリース時は連番追加 (`v2025.08.24.1`)

2. **リリースノート生成**
   - 前回タグからの変更履歴を分析
   - Conventional Commits形式での分類
   - 技術的詳細情報の追加

3. **GitHubリリース作成**
   - 自動タグ作成・push
   - GitHub Release作成
   - リリースノート添付

4. **リリース完了通知**
   - マージされたリリースPRにコメント追加
   - リリース情報・リンクを提供

## 🏷️ バージョン管理

### タグ形式

- **パターン**: `vYYYY.MM.DD[.N]`
- **例**:
  - `v2025.08.24` - 初回リリース
  - `v2025.08.24.1` - 同日2回目
  - `v2025.08.24.2` - 同日3回目

### リリースノート分類

**Conventional Commits対応**:

- ✨ **New Feature** - `feat:` コミット
- 🐛 **Bug Fix** - `fix:` コミット
- 📚 **Documentation** - `docs:` コミット
- 🧪 **Testing** - `test:` コミット
- 🚀 **CI/CD** - `ci:` コミット
- ♻️ **Refactor** - `refactor:` コミット
- 🔧 **Other** - その他のコミット

## 📊 運用フロー

### 通常開発サイクル

1. **開発者**: `feature/xxx` ブランチで機能開発
2. **開発者**: `feature/xxx` → `develop` へPR作成・マージ
3. **自動**: develop への push で リリースPR自動作成
4. **自動**: develop の先頭が 24 時間経ち、全チェックが通るとリリース PR を自動マージ（止めたいときは draft にする。terraform/・supabase/・*.sql を含む場合は手動マージ）
5. **自動**: Vercel が本番をデプロイ → `production-smoke.yml` が 200 を確認
6. **自動**: main への push でリリース・タグ作成（自動マージ後は、`GITHUB_TOKEN` のマージが push 起動の workflow を起動しないため、release-auto-merge.yml が release.yml を `--ref main` で dispatch する）

### ホットフィックス対応

```bash
# 緊急修正の場合
git checkout main
git checkout -b hotfix/urgent-fix
# 修正作業
git commit -m "fix: critical security issue"

# mainに直接マージ（例外的運用）
git checkout main
git merge hotfix/urgent-fix
git push origin main
# → 自動リリース実行

# developにも反映
git checkout develop
git merge main
git push origin develop
```

## ⚙️ 設定・カスタマイズ

### 必要な権限

```yaml
permissions:
  contents: write # タグ作成・リリース
  pull-requests: write # PR作成・更新・コメント
```

### 環境変数

- `GITHUB_TOKEN`: GitHub API操作用（自動提供）

### カスタマイズ箇所

#### リリースPRテンプレート変更

`e2e-develop.yml` の create-release-pr ジョブの以下セクションを編集:

```bash
# Add quality check reminder
echo "## ✅ Release Checklist" >> release_notes.md
echo "- [ ] All CI checks pass" >> release_notes.md
# チェック項目の追加・変更
```

#### バージョン形式変更

`release.yml`（`create-release` ジョブ）の以下セクションを編集:

```bash
# Generate semantic version based on date
current_date=$(date +"%Y.%m.%d")
version_tag="v$current_date"
# フォーマット変更可能
```

#### コミット分類ルール変更

`release.yml`（`create-release` ジョブ）の以下セクションでカスタマイズ:

```bash
if [[ $commit_msg == feat:* ]]; then
  echo "- ✨ **New Feature**: ${commit_msg#feat: }"
elif [[ $commit_msg == fix:* ]]; then
  echo "- 🐛 **Bug Fix**: ${commit_msg#fix: }"
# 分類ルールの追加・変更
```

## 🔧 トラブルシューティング

### よくある問題

**1. PR作成エラー**

```
Error: GraphQL error: A pull request already exists
```

**解決**: 既存PR確認ロジックが正常動作していることを確認

**2. タグ作成エラー**

```
Error: tag 'v2025.08.24' already exists
```

**解決**: タグ重複防止ロジックが正常動作（通常は自動解決）

**3. GitHub API権限エラー**

```
Error: Resource not accessible by integration
```

**解決**: リポジトリ設定でGitHub Actionsの権限を確認

### デバッグ方法

**1. ワークフロー実行ログ確認**

- GitHub → Actions タブで実行結果確認
- 各ステップの詳細ログをチェック

**2. 手動実行テスト**

```bash
# ローカルでスクリプト部分テスト
git log --oneline --no-merges main..develop
git diff --name-only main..develop
```

**3. dry-run オプション追加**

```bash
# テスト用にecho文でコマンド確認
echo "gh pr create --base main --head develop --title ..."
```

## 📈 期待される効果

### 開発チーム

- **リリース作業時間**: 90%短縮
- **ヒューマンエラー**: 大幅削減
- **リリース品質**: 一貫性確保

### プロジェクト管理

- **リリース頻度**: 向上
- **変更履歴**: 自動記録・追跡
- **バージョン管理**: 体系化

### 運用負荷

- **手動作業**: 最小化
- **ドキュメント**: 自動生成・更新
- **リリースノート**: 標準化

---

> この自動リリース機能により、Git Flow戦略に基づく継続的デリバリーが実現されます。
