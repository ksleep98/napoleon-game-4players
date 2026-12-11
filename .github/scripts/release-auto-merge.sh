#!/usr/bin/env bash
# リリース PR（develop → main）を自動マージしてよいか判定する。マージ・コメントは
# 呼び出し側（.github/workflows/release-auto-merge.yml）が行い、ここは GitHub を読むだけ。
#
# Usage: release-auto-merge.sh <PR number>
# Output (stdout の最終行):
#   <DECISION> <headRefOid|-> <wait_seconds> <key|-> <detail...>
#
#   MERGE     全条件を満たした。マージしてよい（headRefOid に固定してマージすること）
#   SOAKING   チェックは通っているが、develop の先頭コミットが SOAK_HOURS 時間に満たない
#             → 呼び出し側は wait_seconds 後に再評価する
#   PENDING   必須チェックが未完了・未到着、または mergeable が未確定 → 再評価する
#             （head が PENDING_TIMEOUT_HOURS 時間より古いのに揃わないときは MANUAL）
#   FAIL      チェックが失敗している・コンフリクトしている。再試行しない
#             （develop に新しいコミットが入る＝新しい headRefOid で再評価される）
#   MANUAL    自動マージの対象外。key は理由の識別子（コメントの重複防止に使う）。再試行しない
#   SKIP      対象となるリリース PR ではない
#
# 判定の方針:
# - Terraform Cloud の commit status（`Terraform Cloud/*`）は無視する。HCP Terraform を
#   止めている間は赤・欠落になるため。代わりに terraform/ に差分がある PR は MANUAL にする
# - mergeStateStatus は見ない。無視した Terraform Cloud の status が赤だと UNSTABLE に
#   なり、実際の問題と区別できないため。チェックの評価は自前で行い、GitHub の判断は
#   mergeable（コンフリクトの有無）だけ使う。main の ruleset は必須チェックが無いので、
#   マージ自体を止める要素は PR 必須とコンフリクトだけ
# - 「develop の先頭がまだ新しい」ことは、develop にマージが入るたびに headRefOid が
#   変わるので、コミット日時を見るだけで足りる（時計は自然にリセットされる）
set -euo pipefail

SOAK_HOURS="${SOAK_HOURS:-24}"
MAX_FILES="${MAX_FILES:-100}"
# 未完了のチェックを待つ間隔、mergeable 未確定の再評価間隔
PENDING_WAIT_SECONDS="${PENDING_WAIT_SECONDS:-600}"
# 1 回の待機の上限（retry-later ジョブのタイムアウトより短くする）
MAX_WAIT_SECONDS="${MAX_WAIT_SECONDS:-3600}"
# 必須チェックが揃わないまま、head がこれより古くなったら待つのをやめて手動にする
PENDING_TIMEOUT_HOURS="${PENDING_TIMEOUT_HOURS:-6}"

BASE_BRANCH="main"
HEAD_BRANCH="develop"
RELEASE_AUTHOR="app/github-actions"

# 無視するチェック（HCP Terraform が止まっている間は赤・欠落になる）
IGNORED_CHECK_PREFIX="Terraform Cloud/"
# この自動マージ workflow 自身のチェック。pull_request 起動の run は PR の statusCheckRollup に
# 載り、評価中に自分自身が pending / cancelled として見えて詰まるので無視する
SELF_WORKFLOW_NAME="Release Auto Merge"
# 必ず成功していること（リリース PR 作成時に e2e-develop.yml が起動するもの）
REQUIRED_CHECKS=("e2e-develop" "release / build-and-test")
# main..develop の差分がこの条件に合うときだけ必須になる（e2e-develop.yml の
# create-release-pr が python.yml を起動する条件と同じ。変えるときは両方直すこと）
PYTHON_CHECK="python / lint + security"
PYTHON_PATHS_REGEX='^(python/|src/lib/napoleonCardRules\.ts$|src/lib/ai/gameSimulator\.ts$|scripts/dump-rule-fixtures\.ts$|\.github/workflows/python\.yml$)'
# 手動でしかマージしないパス（DB の SQL は本番に手で適用するため、スキーマを先に更新する必要がある）
# .github/workflows/ は、GITHUB_TOKEN が workflow ファイルを含むマージを拒否する可能性があり
# （未検証）、また CI 自体の変更は人が見るべきなので手動にする
MANUAL_PATHS_REGEX='^(terraform/|supabase/|\.github/workflows/)|\.sql$'

pr="$1"

emit() {
  # emit <decision> <oid> <wait> <key> <detail...>
  local decision="$1" oid="$2" wait="$3" key="$4"
  shift 4
  # 1 行の判定を偽装されないよう、detail の改行は空白にする（チェック名・ファイル名由来）
  echo "${decision} ${oid} ${wait} ${key} $(printf '%s' "$*" | tr '\r\n' '  ')"
  exit 0
}

fields='state,isDraft,author,baseRefName,headRefName,headRefOid,isCrossRepository,mergeable,changedFiles,statusCheckRollup'
info=$(gh pr view "$pr" --json "$fields")

if [ "$(jq -r '.state' <<<"$info")" != "OPEN" ] ||
  [ "$(jq -r '.baseRefName' <<<"$info")" != "$BASE_BRANCH" ] ||
  [ "$(jq -r '.headRefName' <<<"$info")" != "$HEAD_BRANCH" ] ||
  [ "$(jq -r '.isCrossRepository' <<<"$info")" != "false" ] ||
  [ "$(jq -r '.author.login' <<<"$info")" != "$RELEASE_AUTHOR" ]; then
  emit SKIP - 0 - "not an open release PR (${HEAD_BRANCH} -> ${BASE_BRANCH}) created by ${RELEASE_AUTHOR}"
fi

head_oid=$(jq -r '.headRefOid' <<<"$info")

# --- 手動マージにする条件（再試行しない） ---

# draft は「止めておく」ためのスイッチ（ラベルは Terraform 管理で、今は適用できない）
if [ "$(jq -r '.isDraft' <<<"$info")" = "true" ]; then
  emit MANUAL "$head_oid" 0 draft "the PR is a draft"
fi

changed_files=$(jq -r '.changedFiles' <<<"$info")
if [ "$changed_files" -gt "$MAX_FILES" ]; then
  emit MANUAL "$head_oid" 0 too-many-files "${changed_files} files changed (> ${MAX_FILES})"
fi

files=$(gh pr view "$pr" --json files --jq '.files[].path')
manual_hits=$(grep -E "$MANUAL_PATHS_REGEX" <<<"$files" || true)
if [ -n "$manual_hits" ]; then
  emit MANUAL "$head_oid" 0 manual-paths "touches terraform/, supabase/, .github/workflows/ or *.sql: $(head -n 5 <<<"$manual_hits" | tr '\n' ' ')"
fi

# --- head の経過時間（soak とチェック待ちのタイムアウトで使う）。
# develop の先頭コミット（= PR の head）の committer date ---

repo="${GH_REPO:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
committed_at=$(gh api "repos/${repo}/commits/${head_oid}" --jq '.commit.committer.date')
committed_epoch=$(jq -rn --arg d "$committed_at" '$d | fromdateiso8601')
now=$(date -u +%s)
age=$((now - committed_epoch))

# --- チェックの評価 ---

required=("${REQUIRED_CHECKS[@]}")
if grep -qE "$PYTHON_PATHS_REGEX" <<<"$files"; then
  required+=("$PYTHON_CHECK")
fi

# 同名のチェックは最新の 1 件だけ見る（デプロイ状態の更新で E2E が何度も起動し、
# 古い実行が cancelled / skipped で残ることがあるため）。
# CheckRun は status / conclusion、commit status は state を ok / pending / fail に正規化する
evaluated=$(jq -c --arg ignored "$IGNORED_CHECK_PREFIX" --arg self "$SELF_WORKFLOW_NAME" '
  [ .statusCheckRollup[]
    | select(.workflowName != $self)
    | if .__typename == "CheckRun" then
        { name: (.name | gsub("[\\r\\n]"; " ")), at: (.startedAt // ""),
          result: (if .status != "COMPLETED" then "pending"
                   elif (.conclusion | IN("SUCCESS", "NEUTRAL", "SKIPPED")) then "ok"
                   else "fail" end),
          success: (.conclusion == "SUCCESS") }
      else
        { name: (.context | gsub("[\\r\\n]"; " ")), at: (.startedAt // ""),
          result: (if .state == "SUCCESS" then "ok"
                   elif (.state | IN("PENDING", "EXPECTED")) then "pending"
                   else "fail" end),
          success: (.state == "SUCCESS") }
      end
    | select(.name | startswith($ignored) | not)
  ]
  | group_by(.name) | map(sort_by(.at) | last)
' <<<"$info")

failing=$(jq -r '[.[] | select(.result == "fail") | .name] | join(", ")' <<<"$evaluated")
if [ -n "$failing" ]; then
  emit FAIL "$head_oid" 0 - "failing checks: ${failing}"
fi

# 必須チェックは「存在して、最新の実行が成功」であること（skipped は不可）
not_ready=()
for name in "${required[@]}"; do
  ok=$(jq -r --arg n "$name" '[.[] | select(.name == $n and .success)] | length' <<<"$evaluated")
  [ "$ok" -ge 1 ] || not_ready+=("$name")
done
pending=$(jq -r '[.[] | select(.result == "pending") | .name] | join(", ")' <<<"$evaluated")
if [ "${#not_ready[@]}" -gt 0 ] || [ -n "$pending" ]; then
  # いつまでも揃わないチェック（欠落・止まった run）を永遠に待たない
  if [ "$age" -ge $((PENDING_TIMEOUT_HOURS * 3600)) ]; then
    emit MANUAL "$head_oid" 0 "pending-timeout-${head_oid:0:7}" "checks did not complete within ${PENDING_TIMEOUT_HOURS}h of the head commit (required not succeeded: ${not_ready[*]:-none}; pending: ${pending:-none})"
  fi
  emit PENDING "$head_oid" "$PENDING_WAIT_SECONDS" - "required not succeeded yet: ${not_ready[*]:-none}; pending: ${pending:-none}"
fi

# --- mergeable（GitHub の再計算は非同期。UNKNOWN の間は少し待つ） ---

mergeable=$(jq -r '.mergeable' <<<"$info")
for _ in 1 2 3 4 5 6; do
  [ "$mergeable" != "UNKNOWN" ] && break
  sleep 5
  mergeable=$(gh pr view "$pr" --json mergeable --jq '.mergeable')
done
case "$mergeable" in
  MERGEABLE) ;;
  CONFLICTING) emit FAIL "$head_oid" 0 - "merge conflict between ${HEAD_BRANCH} and ${BASE_BRANCH}" ;;
  *) emit PENDING "$head_oid" "$PENDING_WAIT_SECONDS" - "mergeable is ${mergeable}" ;;
esac

# --- soak ---

need=$((SOAK_HOURS * 3600))
if [ "$age" -lt "$need" ]; then
  remaining=$((need - age))
  wait=$((remaining + 60))
  [ "$wait" -le "$MAX_WAIT_SECONDS" ] || wait="$MAX_WAIT_SECONDS"
  emit SOAKING "$head_oid" "$wait" - "head committed at ${committed_at}; $((remaining / 60)) min left of ${SOAK_HOURS}h soak"
fi

emit MERGE "$head_oid" 0 - "all checks passed; head committed at ${committed_at} (>= ${SOAK_HOURS}h ago)"
