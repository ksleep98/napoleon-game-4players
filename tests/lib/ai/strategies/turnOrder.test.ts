/**
 * 手番（座席順）を意識した判断（turnOrder）の不変条件テスト
 *
 * 各パターンについて「この局面では必ずこの性質が成り立つ」を検証する
 * （内部の重みや分岐の写経はしない）。
 *
 * 役割: N=ナポレオン / J=副官 / X・Y=連合軍。座席順は cycle の並び。
 * 切り札は♥、リードスートは♦。副官指定カードは♣A。
 */

import { selectBestStrategicCard } from '@/lib/ai/strategicCardEvaluator'
import { getTeamStance } from '@/lib/ai/strategies/adjutantInference'
import { getCardStrengthSafe, isFaceCard } from '@/lib/ai/strategies/helpers'
import {
  buildTrickContext,
  computeLeadRightValue,
  restrictLeadCandidatesByTurnOrder,
  selectFollowCardByTurnOrder,
  selectLeadCardToDrawFaceCards,
} from '@/lib/ai/strategies/turnOrder'
import {
  createDeck,
  GAME_PHASES,
  LEAD_RIGHT_VALUES,
  SUIT_ENUM,
  TEAM_STANCES,
  TURN_ORDER_PATTERNS,
} from '@/lib/constants'
import { maskAdjutantIdentityForPlayer } from '@/lib/game/maskGameState'
import { determineWinnerWithSpecialRules } from '@/lib/napoleonCardRules'
import type { Card, GameState, Player, Suit, Trick } from '@/types/game'

type Role = 'N' | 'J' | 'X' | 'Y'
type Rank = Card['rank']

const DECK = createDeck()
const c = (suit: Suit, rank: Rank): Card => {
  const found = DECK.find((card) => card.suit === suit && card.rank === rank)
  if (!found) throw new Error(`card not found: ${suit} ${rank}`)
  return found
}

const D = SUIT_ENUM.DIAMONDS
const S = SUIT_ENUM.SPADES
const H = SUIT_ENUM.HEARTS
const CL = SUIT_ENUM.CLUBS
const TRUMP = H
const ADJUTANT_CARD = c(CL, 'A')

const FILLER = [c(CL, '3'), c(CL, '4'), c(CL, '5'), c(CL, '6')]

interface Setup {
  /** 座席順（players の並び）。手番は先頭から時計回り */
  cycle: Role[]
  /** 現在トリックの既出札（出した順） */
  plays: Array<[Role, Card]>
  /** 役割ごとの追加手札（フィラーに足す） */
  hands?: Partial<Record<Role, Card[]>>
  /** 副官指定カードが場に出て副官が公開済みか */
  revealed?: boolean
  /** 履歴トリックに入れて「見えている」状態にする札 */
  seenCards?: Card[]
}

const makePlayer = (role: Role, hand: Card[]): Player => ({
  id: role,
  name: role,
  hand,
  isNapoleon: role === 'N',
  isAdjutant: role === 'J',
  isAI: true,
  position: 1,
})

function build(setup: Setup): GameState {
  const { cycle, plays, hands = {}, revealed = true, seenCards = [] } = setup
  const historyCards = [
    ...(revealed ? [{ role: 'J' as Role, card: ADJUTANT_CARD }] : []),
    ...seenCards.map((card) => ({ role: 'X' as Role, card })),
  ]
  const history: Trick = {
    id: 'history',
    cards: historyCards.map((h, order) => ({
      playerId: h.role,
      card: h.card,
      order,
    })),
    leadingSuit: historyCards[0]?.card.suit,
    completed: true,
    winnerPlayerId: 'N',
  }
  const current: Trick = {
    id: 'current',
    cards: plays.map(([playerId, card], order) => ({ playerId, card, order })),
    leadingSuit: plays[0]?.[1].suit,
    completed: false,
  }
  return {
    id: 'game',
    players: cycle.map((role) =>
      makePlayer(role, [...(hands[role] ?? []), ...FILLER])
    ),
    currentTrick: current,
    tricks: [history],
    currentPlayerIndex: 0,
    phase: GAME_PHASES.PLAYING,
    trumpSuit: TRUMP,
    napoleonDeclaration: {
      playerId: 'N',
      targetTricks: 13,
      suit: TRUMP,
      adjutantCard: ADJUTANT_CARD,
    },
    napoleonCard: ADJUTANT_CARD,
    hiddenCards: [],
    passedPlayers: [],
    declarationTurn: 0,
    needsRedeal: false,
    soloNapoleon: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as unknown as GameState
}

/** 実際の勝者判定で「この札を出した後の勝者」を求める */
function winnerAfter(
  state: GameState,
  viewer: Role,
  card: Card
): string | undefined {
  const probe: Trick = {
    ...state.currentTrick,
    cards: [
      ...state.currentTrick.cards,
      { playerId: viewer, card, order: state.currentTrick.cards.length },
    ],
  }
  return determineWinnerWithSpecialRules(
    probe,
    TRUMP,
    state.tricks.length === 0
  )?.playerId
}

const currentWinner = (state: GameState): string | undefined =>
  determineWinnerWithSpecialRules(state.currentTrick, TRUMP, false)?.playerId

const viewerOf = (state: GameState, role: Role): Player => {
  const found = state.players.find((p) => p.id === role)
  if (!found) throw new Error(`no player ${role}`)
  return found
}

const follow = (
  state: GameState,
  viewer: Role,
  playable: Card[],
  playAggressively = false
) =>
  selectFollowCardByTurnOrder({
    playableCards: playable,
    currentTrick: state.currentTrick,
    gameState: state,
    player: viewerOf(state, viewer),
    playAggressively,
  })

describe('computeLeadRightValue（リード権の価値）', () => {
  const value = (cycle: Role[], viewer: Role) =>
    computeLeadRightValue(build({ cycle, plays: [] }), viewer)

  it('副官 → ナポレオン → 連合 → 連合: 副官から見て価値が低い（パターン8の並び）', () => {
    expect(value(['J', 'N', 'X', 'Y'], 'J')).toBe(LEAD_RIGHT_VALUES.NEGATIVE)
  })

  it('副官 → 連合 → 連合 → ナポレオン: 副官から見て価値が高い（パターン9の並び）', () => {
    expect(value(['J', 'X', 'Y', 'N'], 'J')).toBe(LEAD_RIGHT_VALUES.POSITIVE)
  })

  it('味方が3番手なら中立', () => {
    expect(value(['J', 'X', 'N', 'Y'], 'J')).toBe(LEAD_RIGHT_VALUES.NEUTRAL)
  })

  it('一般化: ナポレオン・連合軍にも同じ規則が適用される', () => {
    expect(value(['N', 'J', 'X', 'Y'], 'N')).toBe(LEAD_RIGHT_VALUES.NEGATIVE)
    expect(value(['N', 'X', 'Y', 'J'], 'N')).toBe(LEAD_RIGHT_VALUES.POSITIVE)
    expect(value(['X', 'Y', 'N', 'J'], 'X')).toBe(LEAD_RIGHT_VALUES.NEGATIVE)
    expect(value(['X', 'N', 'J', 'Y'], 'X')).toBe(LEAD_RIGHT_VALUES.POSITIVE)
  })
})

describe('パターン1: 後ろが全員味方で味方が勝っている → 絵札を流す', () => {
  // 並び N → Y → J → X(自分/4番手)。Y(味方)が♦Kで勝っている
  const state = build({
    cycle: ['N', 'Y', 'J', 'X'],
    plays: [
      ['N', c(D, '5')],
      ['Y', c(D, 'K')],
      ['J', c(D, '4')],
    ],
  })

  it('合法手に勝たない絵札があれば絵札を出し、勝者は味方のまま', () => {
    const playable = [c(D, 'Q'), c(D, '6'), c(D, 'A')]
    const decision = follow(state, 'X', playable)
    expect(decision?.pattern).toBe(TURN_ORDER_PATTERNS.DUMP_FACE_TO_ALLY)
    expect(isFaceCard(decision?.card as Card)).toBe(true)
    expect(winnerAfter(state, 'X', decision?.card as Card)).toBe('Y')
  })

  it('絵札が勝ち札（♦A）しか無いなら、取らずに既存判断へ委ねる', () => {
    const decision = follow(state, 'X', [c(D, 'A'), c(D, '6')])
    expect(decision).toBeNull()
  })

  it('マイティ・表/裏ジャックのような特殊札は流さない', () => {
    // ♥J は切り札の表ジャック。♦J は裏ジャック（切り札♥の裏は♦）
    const decision = follow(state, 'X', [c(D, 'J'), c(D, '6')])
    expect(decision?.card).not.toEqual(c(D, 'J'))
  })
})

describe('パターン2: 後ろが全員味方で敵が勝っている → 最弱の勝ち札で取る', () => {
  // 並び N → J → X(自分) → Y。敵(J)が♦Kで勝ち、場に絵札が2枚
  const state = build({
    cycle: ['N', 'J', 'X', 'Y'],
    plays: [
      ['N', c(D, 'Q')],
      ['J', c(D, 'K')],
    ],
  })

  it('勝てる札のうち最弱で取る', () => {
    // X から見て Y は味方 → 後ろは味方のみ。X の次リードは Y(2) N(3) J(4) で
    // 味方の後ろに敵2人だが、絵札が2枚あるのでリード権の見送りは働かない
    const playable = [c(D, 'A'), c(H, '2'), c(D, '7')]
    const decision = follow(state, 'X', playable)
    expect(decision?.pattern).toBe(
      TURN_ORDER_PATTERNS.WIN_CHEAPLY_BEHIND_ALLIES
    )
    expect(winnerAfter(state, 'X', decision?.card as Card)).toBe('X')
    // それより弱い勝ち札があれば、それを選んでいること
    const winners = playable.filter(
      (card) => winnerAfter(state, 'X', card) === 'X'
    )
    const chosen = getCardStrengthSafe(decision?.card as Card, state)
    expect(winners.length).toBeGreaterThan(0)
    for (const w of winners) {
      expect(getCardStrengthSafe(w, state)).toBeGreaterThanOrEqual(chosen)
    }
  })
})

describe('パターン3: 後ろに敵が残り味方が勝っている', () => {
  it('味方の勝ち札を確実に確保できる札があれば、それでかぶせる', () => {
    // 並び Y → X(自分) → N → J。Y(味方)が♦Kで勝ち、後ろは N・J(敵)。
    // ♥Q・♥J・♦J は既出、マイティ♠Aを持っているので確定
    const state = build({
      cycle: ['Y', 'X', 'N', 'J'],
      plays: [['Y', c(D, 'K')]],
      seenCards: [c(H, 'Q'), c(H, 'J'), c(D, 'J')],
    })
    const mighty = c(S, 'A')
    const decision = follow(state, 'X', [mighty, c(D, '6')])
    expect(decision?.pattern).toBe(
      TURN_ORDER_PATTERNS.COVER_OR_DISCARD_ALLY_WINNING
    )
    expect(winnerAfter(state, 'X', decision?.card as Card)).toBe('X')
  })

  it('確保できる札が無ければ絵札を流さず、勝者を変えない弱い札を捨てる', () => {
    const state = build({
      cycle: ['Y', 'X', 'N', 'J'],
      plays: [['Y', c(D, 'K')]],
    })
    const decision = follow(state, 'X', [c(D, 'Q'), c(D, '6'), c(D, 'A')])
    expect(decision?.pattern).toBe(
      TURN_ORDER_PATTERNS.COVER_OR_DISCARD_ALLY_WINNING
    )
    expect(isFaceCard(decision?.card as Card)).toBe(false)
    expect(winnerAfter(state, 'X', decision?.card as Card)).toBe('Y')
  })
})

describe('パターン4: 後ろに敵が残り敵が勝っている', () => {
  // 並び Y → J(自分) → N → X。敵(Y)が♦Kで勝ち、後ろに X(敵)
  const state = build({
    cycle: ['Y', 'J', 'N', 'X'],
    plays: [['Y', c(D, 'K')]],
  })

  it('確実に勝てる札が無いときは、絵札を出さず勝たない札を捨てる', () => {
    const decision = follow(state, 'J', [c(D, 'A'), c(D, 'Q'), c(D, '6')])
    expect(decision?.pattern).toBe(TURN_ORDER_PATTERNS.WIN_SAFELY_OR_DISCARD)
    expect(isFaceCard(decision?.card as Card)).toBe(false)
    expect(winnerAfter(state, 'J', decision?.card as Card)).toBe('Y')
  })

  it('攻撃的プレイ中は既存の積極策に委ねる（null）', () => {
    expect(follow(state, 'J', [c(D, 'A'), c(D, '6')], true)).toBeNull()
  })

  it('確実に勝てる札（マイティ）があれば取る', () => {
    // 並び Y → J → X → N: 副官から見て次リードのナポレオンは3番手（中立）
    const sure = build({
      cycle: ['Y', 'J', 'X', 'N'],
      plays: [['Y', c(D, 'K')]],
      seenCards: [c(H, 'Q'), c(H, 'J'), c(D, 'J')],
    })
    const decision = follow(sure, 'J', [c(S, 'A'), c(D, '6')])
    expect(decision?.pattern).toBe(TURN_ORDER_PATTERNS.WIN_SAFELY_OR_DISCARD)
    expect(winnerAfter(sure, 'J', decision?.card as Card)).toBe('J')
  })
})

describe('パターン5: 後ろの「不明」は敵として扱う', () => {
  // ナポレオン視点: 副官は未公開。マスク済みビューを通す
  const unrevealed = build({
    cycle: ['N', 'X', 'J', 'Y'],
    plays: [['N', c(D, '5')]],
    revealed: false,
  })
  const view = maskAdjutantIdentityForPlayer(unrevealed, 'N')

  it('不明（または連合軍）のプレイヤーを味方に数えない', () => {
    const ctx = buildTrickContext(view, 'N', view.currentTrick)
    expect(ctx.behind.length).toBe(3)
    for (const seat of ctx.behind) {
      if (seat.stance === TEAM_STANCES.UNKNOWN) {
        expect(seat.isAlly).toBe(false)
      }
      // ナポレオン視点で副官を確定できないので、誰も確定味方にはならない
      expect(seat.stance).not.toBe(TEAM_STANCES.NAPOLEON_TEAM)
    }
    expect(ctx.hasEnemyBehind).toBe(true)
  })

  it('他人の isAdjutant は公開前の閲覧者ビューでは false で届く', () => {
    expect(view.players.find((p) => p.id === 'J')?.isAdjutant).toBe(false)
    expect(getTeamStance(view, 'N', 'J')).not.toBe(TEAM_STANCES.NAPOLEON_TEAM)
  })
})

describe('パターン8: 副官 → ナポレオン → 連合 → 連合（副官が勝つとナポレオンが2番手）', () => {
  // 並び J → N → X → Y。N が先頭リード→ X→ Y →  副官(自分)は4番手
  // ただしトリック順は N, X, Y, J にしたいので cycle を [J,N,X,Y] のまま
  // leader=N で並べる。敵(X)が♦Kで勝っているが場の絵札は1枚だけ
  const plays: Array<[Role, Card]> = [
    ['N', c(D, '5')],
    ['X', c(D, 'K')],
    ['Y', c(D, '3')],
  ]

  it.each([
    ['公開済み', false],
    ['未公開（マスク済みビュー）', true],
  ])(
    '絵札が少ないトリックでは勝てる札があっても勝たない（%s）',
    (_l, masked) => {
      const raw = build({
        cycle: ['J', 'N', 'X', 'Y'],
        plays,
        revealed: !masked,
      })
      const state = masked ? maskAdjutantIdentityForPlayer(raw, 'J') : raw
      const playable = [c(D, 'A'), c(D, '6')]
      const decision = follow(state, 'J', playable)
      expect(decision?.pattern).toBe(TURN_ORDER_PATTERNS.SKIP_LEAD_RIGHT)
      expect(winnerAfter(state, 'J', decision?.card as Card)).not.toBe('J')
    }
  )

  it('絵札が2枚以上あれば見送らず取る', () => {
    const state = build({
      cycle: ['J', 'N', 'X', 'Y'],
      plays: [
        ['N', c(D, 'Q')],
        ['X', c(D, 'K')],
        ['Y', c(D, '3')],
      ],
    })
    const decision = follow(state, 'J', [c(D, 'A'), c(D, '6')])
    expect(winnerAfter(state, 'J', decision?.card as Card)).toBe('J')
  })

  it('絵札0枚のトリックでも見送る', () => {
    const state = build({
      cycle: ['J', 'N', 'X', 'Y'],
      plays: [
        ['N', c(D, '5')],
        ['X', c(D, '9')],
        ['Y', c(D, '3')],
      ],
    })
    const decision = follow(state, 'J', [c(D, 'A'), c(D, '6')])
    expect(winnerAfter(state, 'J', decision?.card as Card)).not.toBe('J')
  })
})

describe('パターン9: 副官 → 連合 → 連合 → ナポレオン（副官が勝つとナポレオンが4番手）', () => {
  // 並び J → X → Y → N。トリックは Y, N, J(自分), X の順。後ろに X(敵)
  const state = build({
    cycle: ['J', 'X', 'Y', 'N'],
    plays: [
      ['Y', c(D, 'K')],
      ['N', c(D, '3')],
    ],
  })

  it('絵札が少ないトリックでも、勝てる札を出してリード権を取りにいく', () => {
    const decision = follow(state, 'J', [c(D, 'A'), c(D, '6')])
    expect(decision?.pattern).toBe(TURN_ORDER_PATTERNS.TAKE_LEAD_RIGHT)
    expect(winnerAfter(state, 'J', decision?.card as Card)).toBe('J')
  })

  it('同じ局面でリード権の価値が中立なら、取りにいかない（対照）', () => {
    const neutral = build({
      cycle: ['J', 'X', 'N', 'Y'],
      plays: [
        ['N', c(D, '3')],
        ['Y', c(D, 'K')],
      ],
    })
    const ctx = buildTrickContext(neutral, 'J', neutral.currentTrick)
    expect(ctx.leadRight).toBe(LEAD_RIGHT_VALUES.NEUTRAL)
    const decision = follow(neutral, 'J', [c(D, 'A'), c(D, '6')])
    expect(decision?.pattern).not.toBe(TURN_ORDER_PATTERNS.TAKE_LEAD_RIGHT)
  })
})

describe('パターン7: 連合軍でナポレオンが4番手 → 絵札を含むスートのリードを避ける', () => {
  // 並び X → Y → J → N: N は自分の3つ後ろ（4番手）
  const state = build({
    cycle: ['X', 'Y', 'J', 'N'],
    plays: [],
    hands: { X: [c(D, 'A'), c(D, '7'), c(S, '9'), c(S, '4')] },
  })

  it('絵札を含むスート（♦）の札を候補から外す', () => {
    const playable = [c(D, 'A'), c(D, '7'), c(S, '9'), c(S, '4')]
    const result = restrictLeadCandidatesByTurnOrder(
      playable,
      state,
      viewerOf(state, 'X')
    )
    expect(result.pattern).toBe(TURN_ORDER_PATTERNS.AVOID_FACE_SUIT_LEAD)
    expect(result.cards.every((card) => card.suit !== D)).toBe(true)
    expect(result.cards.length).toBeGreaterThan(0)
  })

  it('ナポレオンが4番手でなければ制限しない', () => {
    const other = build({
      cycle: ['X', 'N', 'Y', 'J'],
      plays: [],
    })
    const playable = [c(D, 'A'), c(S, '4')]
    const result = restrictLeadCandidatesByTurnOrder(
      playable,
      other,
      viewerOf(other, 'X')
    )
    expect(result.pattern).toBeNull()
    expect(result.cards).toEqual(playable)
  })

  it('ナポレオン側（副官）には適用しない', () => {
    const adj = build({ cycle: ['J', 'X', 'Y', 'N'], plays: [] })
    const playable = [c(D, 'A'), c(S, '4')]
    expect(
      restrictLeadCandidatesByTurnOrder(playable, adj, viewerOf(adj, 'J'))
        .pattern
    ).toBeNull()
  })

  it('候補が全て絵札スートなら、最低限絵札そのものを避ける／無理なら制限しない', () => {
    const playable = [c(D, 'A'), c(D, '7')]
    const result = restrictLeadCandidatesByTurnOrder(
      playable,
      state,
      viewerOf(state, 'X')
    )
    expect(result.cards.length).toBeGreaterThan(0)
    expect(result.cards.some((card) => !isFaceCard(card))).toBe(true)
    expect(result.cards.every((card) => !isFaceCard(card))).toBe(true)
  })
})

describe('パターン6: ナポレオン側で2番手が味方 → 絵札を引き出すリード', () => {
  it('ナポレオン側で2番手が味方なら、非絵札・非切り札でリードする', () => {
    // 並び J → N → X → Y。副官から見て2番手のナポレオンは味方
    const state = build({
      cycle: ['J', 'N', 'X', 'Y'],
      plays: [],
      hands: { J: [c(D, '4'), c(S, '8')] },
    })
    const decision = selectLeadCardToDrawFaceCards(
      [c(D, '4'), c(S, '8'), c(H, '2')],
      state,
      viewerOf(state, 'J')
    )
    expect(decision?.pattern).toBe(TURN_ORDER_PATTERNS.LEAD_TO_DRAW_FACE_CARDS)
    expect(decision?.card.suit).not.toBe(TRUMP)
    expect(isFaceCard(decision?.card as Card)).toBe(false)
  })

  it('2番手が味方でなければ発火しない', () => {
    const state = build({
      cycle: ['J', 'X', 'N', 'Y'],
      plays: [],
    })
    expect(
      selectLeadCardToDrawFaceCards(
        [c(D, '4'), c(S, '8')],
        state,
        viewerOf(state, 'J')
      )
    ).toBeNull()
  })

  it('連合軍には適用しない', () => {
    const state = build({
      cycle: ['X', 'Y', 'N', 'J'],
      plays: [],
    })
    expect(
      selectLeadCardToDrawFaceCards(
        [c(D, '4'), c(S, '8')],
        state,
        viewerOf(state, 'X')
      )
    ).toBeNull()
  })
})

describe('優先順位（既存の判断を壊さない）', () => {
  it('副官呼びに応えられる副官は、手番ルールで見送らない', () => {
    // 副官(J)は4番手で、勝てる札が副官指定カード♣A。場に敵(X)の♣K。
    // パターン8の並びでも、♣A を出して応える既存判断が優先される
    const state = build({
      cycle: ['J', 'N', 'X', 'Y'],
      plays: [
        ['N', c(CL, '5')],
        ['X', c(CL, 'K')],
        ['Y', c(CL, '3')],
      ],
      revealed: false,
      hands: { J: [ADJUTANT_CARD, c(CL, '8')] },
    })
    const view = maskAdjutantIdentityForPlayer(state, 'J')
    const player = viewerOf(view, 'J')
    const picked = selectBestStrategicCard(
      [ADJUTANT_CARD, c(CL, '8')],
      view,
      player
    )
    expect(picked).not.toBeNull()
    expect(winnerAfter(view, 'J', picked as Card)).toBe('J')
  })

  it('統合: 手番ルールでも勝者が味方のまま・絵札を流す（パターン1）', () => {
    const state = build({
      cycle: ['N', 'Y', 'J', 'X'],
      plays: [
        ['N', c(D, '5')],
        ['Y', c(D, 'K')],
        ['J', c(D, '4')],
      ],
      hands: { X: [c(D, 'Q'), c(D, '6')] },
    })
    const player = viewerOf(state, 'X')
    const picked = selectBestStrategicCard(
      [c(D, 'Q'), c(D, '6')],
      state,
      player
    )
    expect(currentWinner(state)).toBe('Y')
    expect(winnerAfter(state, 'X', picked as Card)).toBe('Y')
    expect(isFaceCard(picked as Card)).toBe(true)
  })
})

describe('情報漏洩防止', () => {
  it('turnOrder.ts は他人の isAdjutant を直接読まない', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs')
    const source = fs.readFileSync(
      `${process.cwd()}/src/lib/ai/strategies/turnOrder.ts`,
      'utf8'
    )
    expect(source).not.toMatch(/\.isAdjutant/)
  })

  it('未公開の副官ビューでも、閲覧者自身（副官）は自分がナポレオン側と知っている', () => {
    const raw = build({
      cycle: ['J', 'N', 'X', 'Y'],
      plays: [],
      revealed: false,
    })
    const view = maskAdjutantIdentityForPlayer(raw, 'J')
    expect(computeLeadRightValue(view, 'J')).toBe(LEAD_RIGHT_VALUES.NEGATIVE)
  })
})
