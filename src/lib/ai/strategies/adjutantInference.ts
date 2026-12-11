/**
 * 副官の正体推定（閲覧者視点）
 *
 * 本番では AI の思考前に maskAdjutantIdentityForPlayer（src/lib/game/maskGameState.ts）で
 * 「副官指定カードが場に出るまで、閲覧者以外の isAdjutant を false に落とした」ビューが渡る。
 * つまり未公開時の `isAdjutant === false` は「連合軍確定」ではなく「不明」である。
 * それを連合軍確定と読むと、連合軍 AI が正体不明の副官へ絵札を流したりシグナルを
 * 送ったりする。このモジュールは閲覧者が実際に知り得る情報だけから
 * 「各プレイヤーが副官である確率」を返し、戦略コードが
 * 確定味方 / 確定敵 / 推定 / 不明 を区別できるようにする。
 *
 * ⚠️ 公平性: 使ってよいのは「閲覧者本人の手札」と「場に出た札（tricks / currentTrick）」
 * と公開情報（宣言・指定カード）だけ。マスク済みビューでも他人の手札の実体は
 * 残っている（シミュレーション用）ので、他人の hand を読むと即カンニングになる。
 *
 * 一人ナポレオン（指定カードが埋め札にあった）の扱い:
 * 連合軍の閲覧者からは区別できない（soloNapoleon は公開まで undefined で届く）。
 * 埋め札 4 枚・各手札 12 枚の比率で「誰も副官ではない」確率に事前重みを割り当てる。
 * そのため未確定時の確率の総和は 1 未満になりうる（残りがソロの確率）。
 * ナポレオン本人は埋め札を見ているので、ソロかどうかを常に知っている。
 */

import { GAME_CONFIG, SPECIAL_CARDS, TEAM_STANCES } from '@/lib/constants'
import { determineWinnerWithSpecialRules } from '@/lib/napoleonCardRules'
import type { Card, GameState, Player, Suit, Trick } from '@/types/game'
import { isAdjutantIdentityPublic } from '@/utils/gameUtils'
import { isFaceCard } from './helpers'

export type TeamStance = (typeof TEAM_STANCES)[keyof typeof TEAM_STANCES]

/**
 * 推定の重み・閾値
 *
 * 行動からの推定は「その行動の起こりやすさの比（尤度比）」を掛け合わせる素朴なベイズ更新。
 * 数値は厳密な推定値ではなく、1 回の観測で確定扱いにならない程度の控えめな値にしてある。
 */
export const ADJUTANT_INFERENCE = {
  /**
   * 副官確率がこれ以上なら「推定副官」= ナポレオン側として扱う。
   * 0.6: 連合軍視点で片方の候補がボイドで消えると残りは 0.75 になり超える。
   * 事前分布（連合軍視点で各 3/7 ≈ 0.43、ナポレオン視点で各 1/3）では超えない。
   */
  LIKELY_ADJUTANT_THRESHOLD: 0.6,
  /**
   * 副官確率がこれ以下なら「推定連合軍」として味方扱いしてよい。
   * 0.2: 絵札を渡す・シグナルを送る相手は、5 回に 1 回以下しか裏切られない相手に限る。
   * 事前分布の 0.43 では味方扱いしない（= 不明のプレイヤーへ無条件に絵札を流さない）。
   */
  TRUSTED_ALLY_MAX_PROBABILITY: 0.2,
  /**
   * ナポレオンが勝っているトリックへ、上から取らずに絵札を流した。
   * 連合軍がナポレオンへ絵札を献上する理由はほぼ無い（フォロー義務で他に札が無い場合だけ）
   * ので強めの証拠とする。
   */
  FED_NAPOLEON_LIKELIHOOD: 3,
  /**
   * ナポレオンが勝っているトリックで、ボイドなのに切り札で取りに行かず
   * 非絵札を捨てた（= ナポレオンを上から取らなかった）。
   * 切り札が無いだけの可能性も高いので弱い証拠にとどめる。
   */
  DECLINED_RUFF_LIKELIHOOD: 1.5,
  /**
   * ナポレオンが勝っていたトリックを上から奪った。
   * 副官も「ナポレオンより強い札しか無い」場合は奪わざるを得ないので、
   * 消去ではなく確率を下げるだけにする。
   */
  OVERTOOK_NAPOLEON_LIKELIHOOD: 0.4,
  /**
   * 連合軍確定のプレイヤー（閲覧者本人など）が勝っているトリックへ絵札を流した。
   * 副官がわざわざ連合軍へ絵札を渡す理由は無いので、副官らしさを下げる。
   */
  FED_KNOWN_ALLIANCE_LIKELIHOOD: 1 / 3,
  /** 行動証拠の累積倍率の下限・上限。行動だけで確定（0 / 1）扱いにしないため */
  MIN_EVIDENCE_FACTOR: 0.05,
  MAX_EVIDENCE_FACTOR: 20,
} as const

/**
 * 一人ナポレオンの事前重み（候補 1 人あたりの重みを 1 としたときの比）。
 * 指定カードは「他の連合軍候補の手札（各 12 枚）」か「埋め札（4 枚）」のどこかにある。
 * （ナポレオンが自分の手札の札を指定することは通常ないので、ナポレオンの元手札は除く）
 */
const SOLO_PRIOR_WEIGHT =
  GAME_CONFIG.HIDDEN_CARDS / GAME_CONFIG.CARDS_PER_PLAYER

export interface AdjutantInference {
  /** 副官の正体（またはソロであること）が閲覧者にとって確定しているか */
  isResolved: boolean
  /**
   * playerId → 副官である確率。未確定の推定ではナポレオン本人は 0。
   * ただしナポレオンが自分の手札の札を指定した場合、findAdjutant がナポレオン自身に
   * isAdjutant を立てるので、確定ケース（isResolved）ではナポレオンが 1 になりうる
   */
  probabilities: Record<string, number>
  /** 副官が存在しない（一人ナポレオン）確率 */
  soloProbability: number
}

function isSameCard(a: Card, b: Card): boolean {
  return a.suit === b.suit && a.rank === b.rank
}

function getAdjutantCard(gameState: GameState): Card | undefined {
  return gameState.napoleonDeclaration?.adjutantCard ?? gameState.napoleonCard
}

function getTrumpSuit(gameState: GameState): Suit {
  return (
    gameState.trumpSuit ??
    gameState.napoleonDeclaration?.suit ??
    SPECIAL_CARDS.MIGHTY_SUIT
  )
}

/** 場に出た全トリック（完了済み + 進行中）。isFirstTrick 判定用に序数を添える */
function getObservedTricks(
  gameState: GameState
): { trick: Trick; isFirstTrick: boolean }[] {
  const observed = gameState.tricks.map((trick, index) => ({
    trick,
    isFirstTrick: index === 0,
  }))
  const current = gameState.currentTrick
  if (
    current &&
    current.cards.length > 0 &&
    !gameState.tricks.some((trick) => trick.id === current.id)
  ) {
    observed.push({
      trick: current,
      isFirstTrick: gameState.tricks.length === 0,
    })
  }
  return observed
}

function buildResolved(
  gameState: GameState,
  adjutantId: string | null,
  soloProbability: number
): AdjutantInference {
  const probabilities: Record<string, number> = {}
  for (const player of gameState.players) {
    probabilities[player.id] = player.id === adjutantId ? 1 : 0
  }
  return { isResolved: true, probabilities, soloProbability }
}

/**
 * 確定情報だけで正体が決まる場合はその結果を返す。決まらなければ null
 */
function resolveFromCertainInformation(
  gameState: GameState,
  viewer: Player | undefined,
  adjutantCard: Card | undefined
): AdjutantInference | null {
  // 1. isAdjutant === true は常に真の値（マスクは false へ落とすだけで true を捏造しない）。
  //    公開後・閲覧者本人・未マスクのシミュレーション状態はここで確定する。
  const flagged = gameState.players.find((p) => p.isAdjutant)
  if (flagged) return buildResolved(gameState, flagged.id, 0)

  // 2. ソロであることが閲覧者に見えている（公開後、またはナポレオン本人）
  if (gameState.soloNapoleon === true) return buildResolved(gameState, null, 1)

  // 3. 指定カードが場に出た → 出した人が副官（ナポレオンが出したならソロ）
  if (adjutantCard) {
    for (const { trick } of getObservedTricks(gameState)) {
      const played = trick.cards.find((pc) => isSameCard(pc.card, adjutantCard))
      if (!played) continue
      const owner = gameState.players.find((p) => p.id === played.playerId)
      return owner?.isNapoleon
        ? buildResolved(gameState, null, 1)
        : buildResolved(gameState, played.playerId, 0)
    }
  }

  // 4. 公開済み（ゲーム終了など）なのに誰にも副官フラグが無い → 副官不在
  if (isAdjutantIdentityPublic(gameState)) {
    return buildResolved(gameState, null, 1)
  }

  // 5. 指定カードの情報が無い状態（テスト等の合成状態）では推定のしようがない。
  //    本番のプレイ中は指定カードが必ず公開されている（マスクが消すのは競り中だけ）ので、
  //    ここに来るのは合成状態のみ。フラグをそのまま信じる従来挙動に倒す。
  if (!adjutantCard) return buildResolved(gameState, null, 0)

  // 6. 閲覧者自身の手札に指定カードがある → 閲覧者が副官（ナポレオンならソロ）
  if (viewer) {
    const viewerHolds = viewer.hand.some((c) => isSameCard(c, adjutantCard))
    if (viewerHolds) {
      return viewer.isNapoleon
        ? buildResolved(gameState, null, 1)
        : buildResolved(gameState, viewer.id, 0)
    }
    // ナポレオンは交換で捨てた札を知っている
    const discarded =
      viewer.isNapoleon &&
      (gameState.exchangedCards ?? []).some((c) => isSameCard(c, adjutantCard))
    if (discarded) return buildResolved(gameState, null, 1)
  }

  return null
}

/** 指定カードのスートでボイドを示した（フォローしなかった）プレイヤー */
function findPlayersVoidIn(gameState: GameState, suit: Suit): Set<string> {
  const voids = new Set<string>()
  for (const { trick } of getObservedTricks(gameState)) {
    const leadSuit = trick.cards[0]?.card.suit
    if (leadSuit !== suit) continue
    // フォロー義務があるので、リードと違うスートを出した人はそのスートを持っていない
    for (const pc of trick.cards.slice(1)) {
      if (pc.card.suit !== suit) voids.add(pc.playerId)
    }
  }
  return voids
}

/**
 * 場に出た札の出し方から、各候補の「副官らしさ」の倍率を求める
 *
 * 見るのは「その札を出す直前に誰が勝っていたか」と「出した後に勝者が変わったか」だけ。
 * 手札は見えないので「強い札を温存したか」は直接は分からない。代わりに
 * ボイドなのに切り札で取りに行かなかったケースだけを弱い証拠として拾う。
 */
function computeEvidenceFactors(
  gameState: GameState,
  napoleonId: string,
  candidateIds: Set<string>,
  knownAllianceIds: Set<string>
): Map<string, number> {
  const factors = new Map<string, number>()
  for (const id of candidateIds) factors.set(id, 1)

  const trumpSuit = getTrumpSuit(gameState)

  for (const { trick, isFirstTrick } of getObservedTricks(gameState)) {
    const leadSuit = trick.cards[0]?.card.suit
    for (let i = 1; i < trick.cards.length; i++) {
      const played = trick.cards[i]
      if (!candidateIds.has(played.playerId)) continue

      const before = determineWinnerWithSpecialRules(
        { ...trick, cards: trick.cards.slice(0, i) },
        trumpSuit,
        isFirstTrick
      )
      const after = determineWinnerWithSpecialRules(
        { ...trick, cards: trick.cards.slice(0, i + 1) },
        trumpSuit,
        isFirstTrick
      )
      if (!before || !after) continue

      const overtook = after.playerId === played.playerId
      const faceCard = isFaceCard(played.card)
      let likelihood = 1

      if (before.playerId === napoleonId) {
        if (overtook) {
          likelihood = ADJUTANT_INFERENCE.OVERTOOK_NAPOLEON_LIKELIHOOD
        } else if (faceCard) {
          likelihood = ADJUTANT_INFERENCE.FED_NAPOLEON_LIKELIHOOD
        } else if (played.card.suit !== leadSuit) {
          likelihood = ADJUTANT_INFERENCE.DECLINED_RUFF_LIKELIHOOD
        }
      } else if (
        knownAllianceIds.has(before.playerId) &&
        !overtook &&
        faceCard
      ) {
        likelihood = ADJUTANT_INFERENCE.FED_KNOWN_ALLIANCE_LIKELIHOOD
      }

      factors.set(
        played.playerId,
        (factors.get(played.playerId) ?? 1) * likelihood
      )
    }
  }

  for (const [id, factor] of factors) {
    factors.set(
      id,
      Math.min(
        ADJUTANT_INFERENCE.MAX_EVIDENCE_FACTOR,
        Math.max(ADJUTANT_INFERENCE.MIN_EVIDENCE_FACTOR, factor)
      )
    )
  }
  return factors
}

function computeInference(
  gameState: GameState,
  viewerId: string
): AdjutantInference {
  const viewer = gameState.players.find((p) => p.id === viewerId)
  const napoleon = gameState.players.find((p) => p.isNapoleon)
  const adjutantCard = getAdjutantCard(gameState)

  const certain = resolveFromCertainInformation(gameState, viewer, adjutantCard)
  if (certain) return certain
  // resolveFromCertainInformation は指定カードが無ければ必ず確定扱いで返す
  if (!adjutantCard) return buildResolved(gameState, null, 0)

  // 候補: ナポレオンでも閲覧者でもないプレイヤー（閲覧者が副官でないことはここまでで確定）
  const candidates = gameState.players.filter(
    (p) => !p.isNapoleon && p.id !== viewerId
  )
  const voids = findPlayersVoidIn(gameState, adjutantCard.suit)

  // ボイドを示した候補は指定カードを持っていない → 確率 0（ハード制約）
  const liveCandidateIds = new Set(
    candidates.filter((p) => !voids.has(p.id)).map((p) => p.id)
  )
  // 連合軍確定のプレイヤー: 連合軍の閲覧者本人 + ボイドで消えた候補
  const knownAllianceIds = new Set(
    candidates.filter((p) => voids.has(p.id)).map((p) => p.id)
  )
  if (viewer && !viewer.isNapoleon) knownAllianceIds.add(viewer.id)

  const factors = napoleon
    ? computeEvidenceFactors(
        gameState,
        napoleon.id,
        liveCandidateIds,
        knownAllianceIds
      )
    : new Map<string, number>()

  // ナポレオン本人は埋め札を見ているので、ここまで来たならソロではない。
  // soloNapoleon === false は「ソロではないと確定」（未公開なら undefined で届く）。
  const soloWeight =
    viewer?.isNapoleon || gameState.soloNapoleon === false
      ? 0
      : SOLO_PRIOR_WEIGHT

  let total = soloWeight
  for (const id of liveCandidateIds) total += factors.get(id) ?? 1

  const probabilities: Record<string, number> = {}
  for (const player of gameState.players) {
    probabilities[player.id] =
      total > 0 && liveCandidateIds.has(player.id)
        ? (factors.get(player.id) ?? 1) / total
        : 0
  }

  return {
    isResolved: false,
    probabilities,
    soloProbability: total > 0 ? soloWeight / total : 0,
  }
}

// 同じ状態・同じ閲覧者で何度も呼ばれる（候補カードごとの評価など）ためキャッシュする。
// 状態がその場で書き換えられた場合に備え、場の進行を表す署名で無効化する。
const inferenceCache = new WeakMap<
  GameState,
  Map<string, { signature: string; result: AdjutantInference }>
>()

function stateSignature(gameState: GameState, viewerId: string): string {
  const viewer = gameState.players.find((p) => p.id === viewerId)
  return [
    gameState.phase,
    gameState.tricks.length,
    gameState.currentTrick?.cards.length ?? 0,
    viewer?.hand.length ?? -1,
    gameState.players.map((p) => (p.isAdjutant ? 1 : 0)).join(''),
    String(gameState.soloNapoleon),
  ].join('|')
}

/**
 * 閲覧者視点で、各プレイヤーが副官である確率を推定する
 */
export function inferAdjutant(
  gameState: GameState,
  viewerId: string
): AdjutantInference {
  const signature = stateSignature(gameState, viewerId)
  let perViewer = inferenceCache.get(gameState)
  const cached = perViewer?.get(viewerId)
  if (cached && cached.signature === signature) return cached.result

  const result = computeInference(gameState, viewerId)
  if (!perViewer) {
    perViewer = new Map()
    inferenceCache.set(gameState, perViewer)
  }
  perViewer.set(viewerId, { signature, result })
  return result
}

/** 閲覧者視点で、指定プレイヤーが副官である確率 */
export function getAdjutantProbability(
  gameState: GameState,
  viewerId: string,
  playerId: string
): number {
  return inferAdjutant(gameState, viewerId).probabilities[playerId] ?? 0
}

/** 閲覧者自身がナポレオン側（ナポレオン本人 or 副官）か */
export function isViewerOnNapoleonTeam(
  gameState: GameState,
  viewerId: string
): boolean {
  const viewer = gameState.players.find((p) => p.id === viewerId)
  if (!viewer) return false
  if (viewer.isNapoleon || viewer.isAdjutant) return true
  return getAdjutantProbability(gameState, viewerId, viewerId) === 1
}

/**
 * 閲覧者視点での指定プレイヤーの陣営
 *
 * - ナポレオン本人・確定副官・副官確率が LIKELY_ADJUTANT_THRESHOLD 以上 → NAPOLEON_TEAM
 * - 確定連合軍・副官確率が TRUSTED_ALLY_MAX_PROBABILITY 以下 → ALLIANCE
 * - それ以外 → UNKNOWN
 */
export function getTeamStance(
  gameState: GameState,
  viewerId: string,
  playerId: string
): TeamStance {
  const target = gameState.players.find((p) => p.id === playerId)
  if (!target) return TEAM_STANCES.UNKNOWN
  if (target.isNapoleon) return TEAM_STANCES.NAPOLEON_TEAM
  if (playerId === viewerId) {
    return isViewerOnNapoleonTeam(gameState, viewerId)
      ? TEAM_STANCES.NAPOLEON_TEAM
      : TEAM_STANCES.ALLIANCE
  }

  const probability = getAdjutantProbability(gameState, viewerId, playerId)
  if (probability >= ADJUTANT_INFERENCE.LIKELY_ADJUTANT_THRESHOLD) {
    return TEAM_STANCES.NAPOLEON_TEAM
  }
  if (probability <= ADJUTANT_INFERENCE.TRUSTED_ALLY_MAX_PROBABILITY) {
    return TEAM_STANCES.ALLIANCE
  }
  return TEAM_STANCES.UNKNOWN
}

/** 閲覧者視点で、ナポレオン側（確定または推定）とみなすか */
export function isPresumedNapoleonTeam(
  gameState: GameState,
  viewerId: string,
  playerId: string
): boolean {
  return (
    getTeamStance(gameState, viewerId, playerId) === TEAM_STANCES.NAPOLEON_TEAM
  )
}

/**
 * 閲覧者視点で、連合軍側とみなすか
 *
 * UNKNOWN は「閲覧者にとっての敵側」に倒す（味方扱いは確信がある相手だけ）:
 * - ナポレオン側の閲覧者: NAPOLEON_TEAM 以外はすべて連合軍扱い（従来どおり）
 * - 連合軍の閲覧者: ALLIANCE と判断できる相手だけを連合軍（味方）扱い
 */
export function isPresumedAlliance(
  gameState: GameState,
  viewerId: string,
  playerId: string
): boolean {
  const stance = getTeamStance(gameState, viewerId, playerId)
  return isViewerOnNapoleonTeam(gameState, viewerId)
    ? stance !== TEAM_STANCES.NAPOLEON_TEAM
    : stance === TEAM_STANCES.ALLIANCE
}

/**
 * 閲覧者視点で、指定プレイヤーを味方（絵札を渡す・シグナルを送る相手）とみなすか
 */
export function isPresumedAlly(
  gameState: GameState,
  viewerId: string,
  playerId: string
): boolean {
  if (playerId === viewerId) return true
  return isViewerOnNapoleonTeam(gameState, viewerId)
    ? isPresumedNapoleonTeam(gameState, viewerId, playerId)
    : isPresumedAlliance(gameState, viewerId, playerId)
}

/**
 * 閲覧者視点で副官と推定されるプレイヤー（確定含む）。該当者がいなければ undefined
 */
export function findPresumedAdjutant(
  gameState: GameState,
  viewerId: string
): Player | undefined {
  const { probabilities } = inferAdjutant(gameState, viewerId)
  let best: Player | undefined
  let bestProbability = 0
  for (const player of gameState.players) {
    if (player.isNapoleon) continue
    const probability = probabilities[player.id] ?? 0
    if (
      probability >= ADJUTANT_INFERENCE.LIKELY_ADJUTANT_THRESHOLD &&
      probability > bestProbability
    ) {
      best = player
      bestProbability = probability
    }
  }
  return best
}
