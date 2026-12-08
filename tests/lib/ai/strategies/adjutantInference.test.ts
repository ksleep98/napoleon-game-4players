/**
 * 副官の正体推定（adjutantInference）の不変条件テスト
 *
 * 本番の AI は maskAdjutantIdentityForPlayer を通したビューで考える。
 * そこでは未公開の副官も isAdjutant=false で届くので、「false = 連合軍確定」と
 * 読んではいけない。ここでは実際のマスク関数を通したビューに対して、
 * 推定が満たすべき性質（確率の範囲・ハード制約・行動証拠の向き・味方判定）を固定する。
 * 重みの具体的な数値には依存しない。
 */

import { identifyAlliancePartners } from '@/lib/ai/alliance'
import {
  getAdjutantProbability,
  getTeamStance,
  inferAdjutant,
  isPresumedAlly,
} from '@/lib/ai/strategies/adjutantInference'
import { shouldLetPartnerWin } from '@/lib/ai/strategies/allianceCooperation'
import { CARD_VALUES, GAME_PHASES, TEAM_STANCES } from '@/lib/constants'
import { maskAdjutantIdentityForPlayer } from '@/lib/game/maskGameState'
import type { Card, GameState, Player, Suit, Trick } from '@/types/game'

const VIEWER = 'viewer'
const NAPOLEON = 'napoleon'
const TRUE_ADJUTANT = 'adjutant'
const OTHER = 'other'

const card = (suit: Suit, rank: Card['rank']): Card => ({
  id: `${suit}-${rank}`,
  suit,
  rank,
  // 勝者判定は value で強さを比べるため、実際のデッキと同じ値を使う
  value: CARD_VALUES[rank],
})

/** 副官指定カード（公開情報） */
const ADJUTANT_CARD = card('hearts', 'A')

const player = (id: string, hand: Card[], overrides: Partial<Player> = {}) => ({
  id,
  name: id,
  hand,
  isNapoleon: false,
  isAdjutant: false,
  position: 1,
  isAI: true,
  ...overrides,
})

function trick(
  plays: Array<[string, Card]>,
  options: { completed?: boolean; winner?: string } = {}
): Trick {
  return {
    id: `trick-${plays.map(([id, c]) => `${id}:${c.id}`).join(',')}`,
    cards: plays.map(([playerId, c], order) => ({ playerId, card: c, order })),
    leadingSuit: plays[0]?.[1].suit,
    completed: options.completed ?? true,
    winnerPlayerId: options.winner,
  }
}

const EMPTY_TRICK: Trick = { id: 'current', cards: [], completed: false }

/**
 * 未マスクの真の状態。副官は TRUE_ADJUTANT（副官指定カード♥A を保持）
 * 切り札は♠。指定カードはまだ場に出ていない。
 */
function trueState(
  tricks: Trick[] = [],
  currentTrick: Trick = EMPTY_TRICK,
  adjutantHand: Card[] = [ADJUTANT_CARD, card('clubs', '9')],
  otherHand: Card[] = [card('diamonds', '9'), card('clubs', '8')]
): GameState {
  return {
    id: 'game',
    players: [
      player(VIEWER, [card('diamonds', '3'), card('clubs', '3')]),
      player(NAPOLEON, [card('spades', 'K')], { isNapoleon: true }),
      player(TRUE_ADJUTANT, adjutantHand, { isAdjutant: true }),
      player(OTHER, otherHand),
    ],
    currentTrick,
    tricks,
    currentPlayerIndex: 0,
    phase: GAME_PHASES.PLAYING,
    trumpSuit: 'spades',
    napoleonDeclaration: {
      playerId: NAPOLEON,
      targetTricks: 13,
      suit: 'spades',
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
  }
}

const viewOf = (state: GameState, viewerId: string) =>
  maskAdjutantIdentityForPlayer(state, viewerId)

const sumOf = (record: Record<string, number>) =>
  Object.values(record).reduce((a, b) => a + b, 0)

describe('adjutantInference', () => {
  describe('probability bounds', () => {
    const scenarios: Array<[string, GameState]> = [
      ['no tricks yet', trueState()],
      [
        'after a clubs trick',
        trueState([
          trick(
            [
              [NAPOLEON, card('clubs', 'A')],
              [TRUE_ADJUTANT, card('clubs', 'K')],
              [OTHER, card('clubs', '5')],
              [VIEWER, card('clubs', '4')],
            ],
            { winner: NAPOLEON }
          ),
        ]),
      ],
    ]

    it.each(scenarios)(
      'keeps Napoleon at 0 and the sum within [0, 1] (%s)',
      (_label, state) => {
        for (const viewerId of [VIEWER, OTHER, NAPOLEON]) {
          const { probabilities, soloProbability } = inferAdjutant(
            viewOf(state, viewerId),
            viewerId
          )
          expect(probabilities[NAPOLEON]).toBe(0)
          for (const p of Object.values(probabilities)) {
            expect(p).toBeGreaterThanOrEqual(0)
            expect(p).toBeLessThanOrEqual(1)
          }
          expect(sumOf(probabilities) + soloProbability).toBeCloseTo(1)
          expect(sumOf(probabilities)).toBeLessThanOrEqual(1 + 1e-9)
        }
      }
    )

    it('does not give an unrevealed adjutant certainty to an alliance viewer', () => {
      const p = getAdjutantProbability(
        viewOf(trueState(), VIEWER),
        VIEWER,
        TRUE_ADJUTANT
      )
      expect(p).toBeGreaterThan(0)
      expect(p).toBeLessThan(1)
    })

    it('gives Napoleon (who saw the hidden cards) a distribution without solo mass', () => {
      const { probabilities, soloProbability } = inferAdjutant(
        viewOf(trueState(), NAPOLEON),
        NAPOLEON
      )
      expect(soloProbability).toBe(0)
      expect(sumOf(probabilities)).toBeCloseTo(1)
    })
  })

  describe('fairness', () => {
    it('does not read other players hands (moving the adjutant card does not change the result)', () => {
      const original = trueState()
      // 指定カードを OTHER 側へ移した（真の副官が入れ替わった）状態
      const swapped: GameState = {
        ...trueState(
          [],
          EMPTY_TRICK,
          [card('diamonds', '9'), card('clubs', '8')],
          [ADJUTANT_CARD, card('clubs', '9')]
        ),
      }
      swapped.players = swapped.players.map((p) => ({
        ...p,
        isAdjutant: p.id === OTHER,
      }))

      const a = inferAdjutant(viewOf(original, VIEWER), VIEWER)
      const b = inferAdjutant(viewOf(swapped, VIEWER), VIEWER)
      expect(a.probabilities[TRUE_ADJUTANT]).toBeCloseTo(
        b.probabilities[TRUE_ADJUTANT]
      )
      expect(a.probabilities[OTHER]).toBeCloseTo(b.probabilities[OTHER])
    })
  })

  describe('hard constraints', () => {
    it('gives 0 to a player who showed a void in the adjutant card suit before reveal', () => {
      const state = trueState([
        trick(
          [
            [NAPOLEON, card('hearts', 'K')],
            [OTHER, card('clubs', '2')], // ♥ をフォローできなかった
            [VIEWER, card('hearts', '3')],
            [TRUE_ADJUTANT, card('hearts', '4')],
          ],
          { winner: NAPOLEON }
        ),
      ])

      const view = viewOf(state, VIEWER)
      expect(getAdjutantProbability(view, VIEWER, OTHER)).toBe(0)
      expect(getTeamStance(view, VIEWER, OTHER)).toBe(TEAM_STANCES.ALLIANCE)
    })

    it('after reveal, the true adjutant has probability 1 and everyone else 0', () => {
      const state = trueState([
        trick(
          [
            [NAPOLEON, card('hearts', 'K')],
            [TRUE_ADJUTANT, ADJUTANT_CARD],
            [OTHER, card('hearts', '2')],
            [VIEWER, card('hearts', '3')],
          ],
          { winner: TRUE_ADJUTANT }
        ),
      ])

      for (const viewerId of [VIEWER, OTHER, NAPOLEON]) {
        const { probabilities, isResolved } = inferAdjutant(
          viewOf(state, viewerId),
          viewerId
        )
        expect(isResolved).toBe(true)
        expect(probabilities[TRUE_ADJUTANT]).toBe(1)
        expect(probabilities[VIEWER]).toBe(0)
        expect(probabilities[OTHER]).toBe(0)
        expect(probabilities[NAPOLEON]).toBe(0)
      }
    })

    it('the adjutant knows itself from its own hand', () => {
      const view = viewOf(trueState(), TRUE_ADJUTANT)
      expect(getAdjutantProbability(view, TRUE_ADJUTANT, TRUE_ADJUTANT)).toBe(1)
      expect(isPresumedAlly(view, TRUE_ADJUTANT, NAPOLEON)).toBe(true)
      expect(isPresumedAlly(view, TRUE_ADJUTANT, VIEWER)).toBe(false)
    })
  })

  describe('behavioural evidence', () => {
    const napoleonLeadClubs = (adjutantPlay: Card) =>
      trueState([
        trick(
          [
            [NAPOLEON, card('clubs', 'A')],
            [TRUE_ADJUTANT, adjutantPlay],
            [OTHER, card('clubs', '5')],
            [VIEWER, card('clubs', '4')],
          ],
          { winner: NAPOLEON }
        ),
      ])

    it('feeding a face card to a winning Napoleon raises adjutant probability', () => {
      const fed = getAdjutantProbability(
        viewOf(napoleonLeadClubs(card('clubs', 'K')), VIEWER),
        VIEWER,
        TRUE_ADJUTANT
      )
      const notFed = getAdjutantProbability(
        viewOf(napoleonLeadClubs(card('clubs', '6')), VIEWER),
        VIEWER,
        TRUE_ADJUTANT
      )
      expect(fed).toBeGreaterThan(notFed)
    })

    it('overtaking a winning Napoleon lowers adjutant probability', () => {
      const napoleonLeadLow = (adjutantPlay: Card) =>
        trueState([
          trick(
            [
              [NAPOLEON, card('clubs', '9')],
              [TRUE_ADJUTANT, adjutantPlay],
              [OTHER, card('clubs', '5')],
              [VIEWER, card('clubs', '4')],
            ],
            { winner: NAPOLEON }
          ),
        ])

      const overtook = getAdjutantProbability(
        viewOf(napoleonLeadLow(card('clubs', 'Q')), VIEWER),
        VIEWER,
        TRUE_ADJUTANT
      )
      const followedLow = getAdjutantProbability(
        viewOf(napoleonLeadLow(card('clubs', '6')), VIEWER),
        VIEWER,
        TRUE_ADJUTANT
      )
      expect(overtook).toBeLessThan(followedLow)
    })
  })

  describe('alliance AI does not treat a likely adjutant as a partner', () => {
    // OTHER が♥ボイドを示したので、残る候補 TRUE_ADJUTANT の副官確率が高い
    const voidTrick = trick(
      [
        [NAPOLEON, card('hearts', 'K')],
        [OTHER, card('clubs', '2')],
        [VIEWER, card('hearts', '3')],
        [TRUE_ADJUTANT, card('hearts', '4')],
      ],
      { winner: NAPOLEON }
    )

    it('excludes the likely adjutant from alliance partners', () => {
      const view = viewOf(trueState([voidTrick]), VIEWER)

      expect(getTeamStance(view, VIEWER, TRUE_ADJUTANT)).toBe(
        TEAM_STANCES.NAPOLEON_TEAM
      )
      const partners = identifyAlliancePartners(view, VIEWER)
      expect(partners).not.toContain(TRUE_ADJUTANT)
      expect(partners).toContain(OTHER)
    })

    it('does not pass points into a trick won by the likely adjutant', () => {
      const current = trick(
        [
          [TRUE_ADJUTANT, card('diamonds', 'A')],
          [NAPOLEON, card('diamonds', '2')],
          [OTHER, card('diamonds', '5')],
        ],
        { completed: false }
      )
      const view = viewOf(trueState([voidTrick], current), VIEWER)
      const viewer = view.players.find((p) => p.id === VIEWER) as Player

      expect(shouldLetPartnerWin(current, view, viewer, [])).toBe(false)
    })

    it('still passes points into a trick won by a known alliance member', () => {
      const current = trick(
        [
          [OTHER, card('diamonds', 'A')],
          [NAPOLEON, card('diamonds', '2')],
          [TRUE_ADJUTANT, card('diamonds', '5')],
        ],
        { completed: false }
      )
      const view = viewOf(trueState([voidTrick], current), VIEWER)
      const viewer = view.players.find((p) => p.id === VIEWER) as Player

      expect(shouldLetPartnerWin(current, view, viewer, [])).toBe(true)
    })

    it('does not unconditionally treat an unknown player as a partner before any evidence', () => {
      const view = viewOf(trueState(), VIEWER)
      // 事前分布だけでは、どちらの候補も「味方と確信できる」水準にはない
      expect(isPresumedAlly(view, VIEWER, TRUE_ADJUTANT)).toBe(false)
      expect(isPresumedAlly(view, VIEWER, OTHER)).toBe(false)
    })
  })
})
