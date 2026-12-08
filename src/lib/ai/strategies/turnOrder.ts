/**
 * 手番（座席順）を意識した判断
 *
 * 座席順は `gameState.players` の並び。手番は +1 mod 人数で進み、トリックの
 * 勝者が次のトリックをリードする。
 * 誰が味方かは adjutantInference の閲覧者視点の推定のみで決める
 * （他人の isAdjutant は公開前はマスクされているので直接読まない）。
 * 「不明」は安全側（パターン5）で敵として扱う。
 */

import {
  LEAD_RIGHT_VALUES,
  type LeadRightValue,
  SPECIAL_CARDS,
  type TEAM_STANCES,
  TURN_ORDER_PATTERNS,
  TURN_ORDER_THRESHOLDS,
  type TurnOrderPattern,
} from '@/lib/constants'
import {
  determineWinnerWithSpecialRules,
  isCounterJack,
  isMighty,
  isTrumpJack,
} from '@/lib/napoleonCardRules'
import type { Card, GameState, Player, Suit, Trick } from '@/types/game'
import {
  getTeamStance,
  isPresumedAlly,
  isViewerOnNapoleonTeam,
} from './adjutantInference'
import { estimatePlayerVoids, trackAllCards } from './cardCounting'
import {
  getCardStrengthSafe,
  getWeakestCard,
  getWeakestCardPreservingSame2,
  isFaceCard,
} from './helpers'
import {
  getCurrentTrickWinner,
  getWinningCards,
  isTrickSafeAfterPlaying,
  isTrickWonByTeamWithoutPlaying,
} from './trickOutcome'

type TeamStance = (typeof TEAM_STANCES)[keyof typeof TEAM_STANCES]

export interface SeatInfo {
  playerId: string
  stance: TeamStance
  /** 味方とみなすか（不明は false = 敵扱い。パターン5） */
  isAlly: boolean
}

export interface TrickContext {
  /** 自分が何番手か（1〜） */
  seatNumber: number
  /** 自分の後ろにまだ出していないプレイヤー（手番順） */
  behind: SeatInfo[]
  hasEnemyBehind: boolean
  /** 現在トリックを取っているプレイヤー（リード局面では null） */
  currentWinnerId: string | null
  currentWinnerIsAlly: boolean
  /** 自分が勝って次をリードしたときのリード権の価値 */
  leadRight: LeadRightValue
}

export interface TurnOrderDecision {
  card: Card
  pattern: TurnOrderPattern
}

function toSeatInfo(
  gameState: GameState,
  viewerId: string,
  playerId: string
): SeatInfo {
  return {
    playerId,
    stance: getTeamStance(gameState, viewerId, playerId),
    isAlly: isPresumedAlly(gameState, viewerId, playerId),
  }
}

/** 自分の次の手番から数えて count 人（座席順） */
function playersAfter(
  gameState: GameState,
  viewerId: string,
  count: number
): string[] {
  const { players } = gameState
  const myIndex = players.findIndex((p) => p.id === viewerId)
  if (myIndex < 0) return []
  const ids: string[] = []
  for (let i = 1; i <= count && i < players.length; i++) {
    ids.push(players[(myIndex + i) % players.length].id)
  }
  return ids
}

/**
 * 自分が勝って次をリードしたときのリード権の価値
 *
 * 次トリックの席順は 自分(1) → +1(2) → +2(3) → +3(4)。
 * - 味方が4番手 → POSITIVE（味方が最後に切れる）
 * - 味方が2番手で、その後ろ（3・4番手）が両方敵 → NEGATIVE（味方の後ろに敵が2人）
 * - それ以外 → NEUTRAL
 */
export function computeLeadRightValue(
  gameState: GameState,
  viewerId: string
): LeadRightValue {
  const seats = playersAfter(gameState, viewerId, 3).map((id) =>
    isPresumedAlly(gameState, viewerId, id)
  )
  if (seats.length < 3) return LEAD_RIGHT_VALUES.NEUTRAL
  const [second, third, fourth] = seats
  if (fourth) return LEAD_RIGHT_VALUES.POSITIVE
  if (second && !third && !fourth) return LEAD_RIGHT_VALUES.NEGATIVE
  return LEAD_RIGHT_VALUES.NEUTRAL
}

/** トリック文脈を閲覧者（自分）視点で計算する */
export function buildTrickContext(
  gameState: GameState,
  viewerId: string,
  currentTrick: Trick
): TrickContext {
  const { players } = gameState
  const myIndex = players.findIndex((p) => p.id === viewerId)
  const played = new Set(currentTrick.cards.map((c) => c.playerId))

  // 自分の後ろでまだ出していないプレイヤー（座席順）
  const behind: SeatInfo[] = []
  for (let i = 1; i < players.length && myIndex >= 0; i++) {
    const id = players[(myIndex + i) % players.length].id
    if (!played.has(id)) behind.push(toSeatInfo(gameState, viewerId, id))
  }

  const winner = getCurrentTrickWinner(currentTrick, gameState)
  return {
    seatNumber: currentTrick.cards.length + 1,
    behind,
    hasEnemyBehind: behind.some((s) => !s.isAlly),
    currentWinnerId: winner?.playerId ?? null,
    currentWinnerIsAlly: winner
      ? isPresumedAlly(gameState, viewerId, winner.playerId)
      : false,
    leadRight: computeLeadRightValue(gameState, viewerId),
  }
}

function isSpecialStrongCard(card: Card, trumpSuit: Suit): boolean {
  return (
    isMighty(card) ||
    isTrumpJack(card, trumpSuit) ||
    isCounterJack(card, trumpSuit)
  )
}

function getTrumpSuit(gameState: GameState): Suit {
  return (gameState.trumpSuit as Suit) || SPECIAL_CARDS.MIGHTY_SUIT
}

/** この札を出した後のトリックの勝者（特殊ルール込み） */
function getWinnerIdIfPlayed(
  card: Card,
  currentTrick: Trick,
  gameState: GameState,
  playerId: string
): string | null {
  const probe: Trick = {
    ...currentTrick,
    cards: [
      ...currentTrick.cards,
      { card, playerId, order: currentTrick.cards.length },
    ],
  }
  return (
    determineWinnerWithSpecialRules(
      probe,
      getTrumpSuit(gameState),
      gameState.tricks.length === 0
    )?.playerId ?? null
  )
}

function sortByStrength(cards: Card[], gameState: GameState): Card[] {
  return [...cards].sort(
    (a, b) =>
      getCardStrengthSafe(a, gameState) - getCardStrengthSafe(b, gameState)
  )
}

/**
 * 勝たない（できれば絵札でない）最弱札を捨てる
 * 非絵札かつ勝たない札を優先し、無ければ勝たない札、それも無ければ全体の最弱。
 */
function pickDiscard(
  playableCards: Card[],
  currentTrick: Trick,
  gameState: GameState
): Card {
  const winning = new Set(
    getWinningCards(playableCards, currentTrick, gameState).map((c) => c.id)
  )
  const nonWinning = playableCards.filter((c) => !winning.has(c.id))
  const pools = [
    nonWinning.filter((c) => !isFaceCard(c)),
    playableCards.filter((c) => !isFaceCard(c)),
    nonWinning,
    playableCards,
  ]
  const pool = pools.find((p) => p.length > 0) ?? playableCards
  const nonFace = pool.filter((c) => !isFaceCard(c))
  return nonFace.length > 0
    ? getWeakestCardPreservingSame2(nonFace, gameState)
    : getWeakestCard(pool, gameState)
}

export interface FollowTurnOrderInput {
  playableCards: Card[]
  currentTrick: Trick
  gameState: GameState
  player: Player
  /** 攻撃的プレイ（目標達成が危うい）。このとき「見送る」系の判断は行わない */
  playAggressively: boolean
}

/**
 * フォロー時（2〜4番手）の手番判断。パターン 1〜5・8・9。
 * 該当しなければ null を返し、呼び出し側の既存判断に委ねる。
 */
export function selectFollowCardByTurnOrder(
  input: FollowTurnOrderInput
): TurnOrderDecision | null {
  const { playableCards, currentTrick, gameState, player, playAggressively } =
    input
  if (currentTrick.cards.length === 0 || playableCards.length === 0) return null

  const ctx = buildTrickContext(gameState, player.id, currentTrick)
  const trumpSuit = getTrumpSuit(gameState)
  const isTeammate = (id: string) => isPresumedAlly(gameState, player.id, id)
  const winningCards = getWinningCards(playableCards, currentTrick, gameState)
  const facesInTrick = currentTrick.cards.filter((tc) =>
    isFaceCard(tc.card)
  ).length
  const isLowValueTrick =
    facesInTrick <= TURN_ORDER_THRESHOLDS.LOW_FACE_CARD_TRICK_MAX

  const discard = (pattern: TurnOrderPattern): TurnOrderDecision => ({
    card: pickDiscard(playableCards, currentTrick, gameState),
    pattern,
  })
  const lowest = (cards: Card[], pattern: TurnOrderPattern) => ({
    card: sortByStrength(cards, gameState)[0],
    pattern,
  })

  // 味方が勝っている
  if (ctx.currentWinnerIsAlly) {
    if (!ctx.hasEnemyBehind) {
      // パターン1: 後ろが全員味方（または自分が最後）で味方が勝っている
      // → 取りに行かず絵札を流す。勝者が味方のまま変わらない札だけ。
      const dumpable = playableCards.filter(
        (card) =>
          isFaceCard(card) &&
          !isSpecialStrongCard(card, trumpSuit) &&
          isTeammate(
            getWinnerIdIfPlayed(card, currentTrick, gameState, player.id) ?? ''
          ) &&
          getWinnerIdIfPlayed(card, currentTrick, gameState, player.id) !==
            player.id
      )
      if (dumpable.length > 0) {
        return lowest(dumpable, TURN_ORDER_PATTERNS.DUMP_FACE_TO_ALLY)
      }
      return null
    }

    // パターン3: 後ろに敵が残っていて味方が勝っている
    // 味方の勝ち札が後ろの敵に上から取られうるなら、確実に確保できる強い札で
    // かぶせる。取られなさそうなら絵札は流さず弱い札を捨てる。
    const secured = isTrickWonByTeamWithoutPlaying(
      currentTrick,
      gameState,
      player.hand,
      isTeammate
    )
    if (
      !secured &&
      facesInTrick >= TURN_ORDER_THRESHOLDS.COVER_MIN_FACE_CARDS_IN_TRICK
    ) {
      const safeCovers = winningCards.filter((card) =>
        isTrickSafeAfterPlaying(
          card,
          currentTrick,
          gameState,
          player.hand,
          isTeammate
        )
      )
      if (safeCovers.length > 0) {
        return lowest(
          safeCovers,
          TURN_ORDER_PATTERNS.COVER_OR_DISCARD_ALLY_WINNING
        )
      }
    }
    return discard(TURN_ORDER_PATTERNS.COVER_OR_DISCARD_ALLY_WINNING)
  }

  // 敵（または不明＝敵扱い）が勝っている。勝てる札が無ければ既存判断に任せる
  if (winningCards.length === 0) return null

  // パターン8: 自分が勝って次をリードすると味方の後ろに敵が2人残る
  // → 絵札が少ないトリックはリード権を取りにいかない
  const skipForLeadRight =
    ctx.leadRight === LEAD_RIGHT_VALUES.NEGATIVE && isLowValueTrick

  if (!ctx.hasEnemyBehind) {
    // パターン2: 後ろが全員味方で敵が勝っている → 勝てる札のうち最弱で取る
    if (skipForLeadRight) return discard(TURN_ORDER_PATTERNS.SKIP_LEAD_RIGHT)
    return lowest(winningCards, TURN_ORDER_PATTERNS.WIN_CHEAPLY_BEHIND_ALLIES)
  }

  // パターン4: 後ろに敵が残っていて敵が勝っている
  // → 後ろの敵に上から切られない（確実に勝てる）札があれば取る
  const safeWinners = winningCards.filter((card) =>
    isTrickSafeAfterPlaying(
      card,
      currentTrick,
      gameState,
      player.hand,
      isTeammate
    )
  )
  if (safeWinners.length > 0) {
    if (skipForLeadRight) return discard(TURN_ORDER_PATTERNS.SKIP_LEAD_RIGHT)
    return lowest(safeWinners, TURN_ORDER_PATTERNS.WIN_SAFELY_OR_DISCARD)
  }

  // 攻撃的プレイ中は既存の積極策（取りに行く）を壊さない
  if (playAggressively) return null

  // パターン9: 勝って次をリードすると味方が4番手になる
  // → 絵札が少ないトリックでも、勝てるならリード権を取りにいく
  if (ctx.leadRight === LEAD_RIGHT_VALUES.POSITIVE && isLowValueTrick) {
    return lowest(winningCards, TURN_ORDER_PATTERNS.TAKE_LEAD_RIGHT)
  }

  // 確実に勝てる札が無い → 絵札を出さず最弱を捨てる
  return discard(TURN_ORDER_PATTERNS.WIN_SAFELY_OR_DISCARD)
}

/**
 * リード時、手番の並びで避けるべき札を除いた候補を返す（パターン7）。
 *
 * 連合軍（自分がナポレオン側でない）で、ナポレオンが4番手（自分の3つ後ろ）の
 * ときは、絵札を含むスートのリードを避ける: 最後に出すナポレオンに、場に出た
 * 絵札ごと上から取られやすいため。
 * 段階的に緩める: 手札に絵札があるスートを除く → 絵札そのものを除く → 制限なし。
 */
export function restrictLeadCandidatesByTurnOrder(
  playableCards: Card[],
  gameState: GameState,
  player: Player
): { cards: Card[]; pattern: TurnOrderPattern | null } {
  const unrestricted = { cards: playableCards, pattern: null }
  if (isViewerOnNapoleonTeam(gameState, player.id)) return unrestricted

  const [lastSeatId] = playersAfter(
    gameState,
    player.id,
    TURN_ORDER_THRESHOLDS.LAST_SEAT - 1
  ).slice(-1)
  const lastSeatPlayer = gameState.players.find((p) => p.id === lastSeatId)
  if (!lastSeatPlayer?.isNapoleon) return unrestricted

  const suitsWithFace = new Set(
    player.hand.filter(isFaceCard).map((card) => card.suit)
  )
  const withoutFaceSuits = playableCards.filter(
    (card) => !suitsWithFace.has(card.suit)
  )
  if (withoutFaceSuits.length > 0) {
    return {
      cards: withoutFaceSuits,
      pattern: TURN_ORDER_PATTERNS.AVOID_FACE_SUIT_LEAD,
    }
  }
  const nonFace = playableCards.filter((card) => !isFaceCard(card))
  if (nonFace.length > 0) {
    return {
      cards: nonFace,
      pattern: TURN_ORDER_PATTERNS.AVOID_FACE_SUIT_LEAD,
    }
  }
  return unrestricted
}

/**
 * ナポレオン側で2番手が味方のとき、味方が上を取れそうなスートで
 * 絵札を引き出すリード（パターン6）。
 *
 * 切り札・特殊札を除いた各スートについて、未出の絵札が十分残り、かつ2番手の
 * 味方がそのスートをボイドしていない（＝上を取れる可能性がある）ものから、
 * 未出絵札が最も多いスートの最弱の非絵札で出す。
 */
export function selectLeadCardToDrawFaceCards(
  playableCards: Card[],
  gameState: GameState,
  player: Player
): TurnOrderDecision | null {
  if (!isViewerOnNapoleonTeam(gameState, player.id)) return null
  const [secondId] = playersAfter(gameState, player.id, 1)
  if (!secondId || !isPresumedAlly(gameState, player.id, secondId)) return null

  const trumpSuit = getTrumpSuit(gameState)
  const allyVoids = estimatePlayerVoids(gameState).get(secondId)
  const tracking = trackAllCards(player, gameState).suitTracking

  let best: { card: Card; remainingFaces: number } | null = null
  for (const [suit, info] of tracking) {
    if (suit === trumpSuit || allyVoids?.has(suit)) continue
    if (
      info.remainingFaceCards <
      TURN_ORDER_THRESHOLDS.LEAD_SUIT_MIN_REMAINING_FACE_CARDS
    ) {
      continue
    }
    const candidates = playableCards.filter(
      (card) =>
        card.suit === suit &&
        !isFaceCard(card) &&
        !isSpecialStrongCard(card, trumpSuit)
    )
    if (candidates.length === 0) continue
    if (!best || info.remainingFaceCards > best.remainingFaces) {
      best = {
        card: sortByStrength(candidates, gameState)[0],
        remainingFaces: info.remainingFaceCards,
      }
    }
  }

  return best
    ? { card: best.card, pattern: TURN_ORDER_PATTERNS.LEAD_TO_DRAW_FACE_CARDS }
    : null
}
