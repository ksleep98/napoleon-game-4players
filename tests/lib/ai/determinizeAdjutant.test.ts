/**
 * MCTS の決定論化（determinizeGameState）における副官推定のテスト。
 *
 * 本番の AI はマスク済みビュー（maskAdjutantIdentityForPlayer）で思考するため、
 * 副官未公開のうちは閲覧者本人以外の isAdjutant が false になる。決定論化で
 * 手札を配り直した後、副官もその仮定の手札に合わせて置き直されることを、
 * 実装の写経ではなく「状態の不変条件」として検証する。
 *
 * 検証する不変条件:
 *   1. 未公開・閲覧者が副官でない → 副官指定カードを持つナポレオン以外の
 *      プレイヤー（いれば）がちょうど 1 人 isAdjutant。持ち主がいなければ 0 人
 *   2. ナポレオン本人は決して isAdjutant にならない
 *   3. 閲覧者自身の手札と isAdjutant は変わらない
 *   4. 公開済み → isAdjutant はビューの値から変化しない
 *   5. 閲覧者自身が副官 → 他の誰も isAdjutant にならない
 *   6. 推定は真の手札を漏らさない（他人の手札の割り当てを入れ替えても頻度分布が同じ）
 *   7. 手札枚数・捨て札枚数・デッキ全体が保存され、指定カードはちょうど 1 枚
 */

import { SETUP_DECLARATION_POLICIES } from '@/lib/ab/constants'
import { setupGame } from '@/lib/ab/setup'
import {
  getPlayableCards,
  isGameFinished,
  selectRandomCard,
  simulateCardPlay,
} from '@/lib/ai/gameSimulator'
import { determinizeGameState } from '@/lib/ai/monteCarloAI'
import { determinizeNapoleonGameState } from '@/lib/ai/napoleonMCTS'
import { maskAdjutantIdentityForPlayer } from '@/lib/game/maskGameState'
import { resetToMathRandom, setSeed } from '@/lib/utils/rng'
import type { Card, GameState, Player } from '@/types/game'
import { isAdjutantIdentityPublic } from '@/utils/gameUtils'

const SEEDS = Array.from({ length: 12 }, (_, i) => 7000 + i * 101)
const DETERMINIZATIONS_PER_VIEW = 8
const MAX_REDEALS = 20
/** 推定副官なし（一人ナポレオン扱い）を表す集合キー */
const NO_ADJUTANT = '__none__'
/** 頻度比較用の決定論化回数 */
const FREQUENCY_SAMPLES = 600
/** 頻度の差の許容（600 回なら標準誤差は約 0.02） */
const FREQUENCY_TOLERANCE = 0.1
/** ソロ世界の頻度の上限（一様配布なら約 0.33、推定確率なら約 0.14） */
const SOLO_RATE_UPPER_BOUND = 0.25

/** シードから PLAYING 開始局面を作る（ハーネスと同じ本番相当のセットアップ） */
function initialState(seed: number): GameState {
  const setup = setupGame(
    seed,
    SETUP_DECLARATION_POLICIES.HEURISTIC,
    MAX_REDEALS
  )
  if (!setup) throw new Error(`setup failed for seed ${seed}`)
  return setup.state
}

function adjutantCardIdOf(state: GameState): string {
  const id = state.napoleonDeclaration?.adjutantCard?.id
  if (!id) throw new Error('adjutant card is not declared')
  return id
}

/** 真の状態で合法手をランダムに打ち進める。stop が true になった時点で止める */
function playUntil(
  start: GameState,
  stop: (state: GameState) => boolean
): GameState | null {
  let state = start
  while (!isGameFinished(state)) {
    if (stop(state)) return state
    const current = state.players[state.currentPlayerIndex]
    const playable = getPlayableCards(state, current.id)
    if (playable.length === 0) return null
    state = simulateCardPlay(state, current.id, selectRandomCard(playable))
  }
  return stop(state) ? state : null
}

/** 副官指定カードのナポレオン以外の持ち主（手札・未完了トリック） */
function nonNapoleonHolderIds(state: GameState, cardId: string): string[] {
  const inHand = state.players
    .filter((p) => p.hand.some((c) => c.id === cardId))
    .map((p) => p.id)
  const inTrick = state.currentTrick.cards
    .filter((pc) => pc.card.id === cardId)
    .map((pc) => pc.playerId)
  const napoleonIds = new Set(
    state.players.filter((p) => p.isNapoleon).map((p) => p.id)
  )
  return [...inHand, ...inTrick].filter((id) => !napoleonIds.has(id))
}

function adjutantIds(state: GameState): string[] {
  return state.players.filter((p) => p.isAdjutant).map((p) => p.id)
}

function findPlayer(state: GameState, id: string): Player {
  const player = state.players.find((p) => p.id === id)
  if (!player) throw new Error(`player ${id} not found`)
  return player
}

/** 閲覧者ごとにマスク済みビューを作り、何度か決定論化して検査する */
function forEachDeterminization(
  trueState: GameState,
  check: (view: GameState, viewer: Player, det: GameState) => void
): void {
  for (const truePlayer of trueState.players) {
    const view = maskAdjutantIdentityForPlayer(trueState, truePlayer.id)
    const viewer = findPlayer(view, truePlayer.id)
    for (let i = 0; i < DETERMINIZATIONS_PER_VIEW; i++) {
      check(view, viewer, determinizeGameState(view, viewer))
    }
  }
}

/** 連合軍（ナポレオンでも副官でもない）の閲覧者 ID */
function pickAlliedViewerId(state: GameState): string {
  const ally = state.players.find((p) => !p.isNapoleon && !p.isAdjutant)
  if (!ally) throw new Error('no allied viewer')
  return ally.id
}

/** 閲覧者視点で決定論化を繰り返し、各プレイヤーが副官になった頻度を返す */
function adjutantFrequencies(
  trueState: GameState,
  viewerId: string
): Map<string, number> {
  const view = maskAdjutantIdentityForPlayer(trueState, viewerId)
  const viewer = findPlayer(view, viewerId)
  const counts = new Map<string, number>()
  for (let i = 0; i < FREQUENCY_SAMPLES; i++) {
    const key =
      adjutantIds(determinizeGameState(view, viewer))[0] ?? NO_ADJUTANT
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Map([...counts].map(([k, v]) => [k, v / FREQUENCY_SAMPLES]))
}

afterEach(() => {
  resetToMathRandom()
})

describe('determinizeGameState: adjutant inference', () => {
  it('places exactly the non-Napoleon holder of the adjutant card as adjutant while unrevealed', () => {
    let checkedWithHolder = 0

    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      expect(isAdjutantIdentityPublic(state)).toBe(false)
      const cardId = adjutantCardIdOf(state)

      forEachDeterminization(state, (_view, viewer, det) => {
        if (viewer.isAdjutant) return

        const holders = nonNapoleonHolderIds(det, cardId)
        expect(holders.length).toBeLessThanOrEqual(1)
        expect(adjutantIds(det)).toEqual(holders)
        if (holders.length === 1) checkedWithHolder++
      })
    }

    // 修正前は全員 false だったので、持ち主がいるケースを実際に通っていること
    expect(checkedWithHolder).toBeGreaterThan(0)
  })

  it('never marks Napoleon as adjutant', () => {
    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      forEachDeterminization(state, (_view, _viewer, det) => {
        for (const player of det.players) {
          if (player.isNapoleon) expect(player.isAdjutant).toBe(false)
        }
      })
    }
  })

  it("keeps the viewer's own hand and adjutant flag unchanged", () => {
    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      forEachDeterminization(state, (_view, viewer, det) => {
        const after = findPlayer(det, viewer.id)
        expect(after.hand).toEqual(viewer.hand)
        expect(after.isAdjutant).toBe(viewer.isAdjutant)
      })
    }
  })

  it('leaves nobody else as adjutant when the viewer is the adjutant', () => {
    let checked = 0
    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      forEachDeterminization(state, (_view, viewer, det) => {
        if (!viewer.isAdjutant) return
        expect(adjutantIds(det)).toEqual([viewer.id])
        checked++
      })
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('does not change adjutant flags once the adjutant is public', () => {
    let checked = 0
    for (const seed of SEEDS) {
      setSeed(seed)
      const state = playUntil(initialState(seed), isAdjutantIdentityPublic)
      // 指定カードが出る前に勝敗が決まった局はスキップ
      if (!state) continue

      forEachDeterminization(state, (view, _viewer, det) => {
        expect(det.players.map((p) => p.isAdjutant)).toEqual(
          view.players.map((p) => p.isAdjutant)
        )
        checked++
      })
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('treats the player who just played the adjutant card into the open trick as adjutant', () => {
    let checked = 0
    for (const seed of SEEDS) {
      setSeed(seed)
      const start = initialState(seed)
      const cardId = adjutantCardIdOf(start)
      // 指定カードが未完了トリックにあり、まだ公開扱いではない局面
      const state = playUntil(start, (s) =>
        s.currentTrick.cards.some((pc) => pc.card.id === cardId)
      )
      if (!state || isAdjutantIdentityPublic(state)) continue

      const player = state.currentTrick.cards.find(
        (pc) => pc.card.id === cardId
      )?.playerId
      const playedByNapoleon = findPlayer(state, player as string).isNapoleon

      forEachDeterminization(state, (_view, viewer, det) => {
        if (viewer.isAdjutant) return
        expect(adjutantIds(det)).toEqual(playedByNapoleon ? [] : [player])
        checked++
      })
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('does not leak the true adjutant to an allied viewer', () => {
    // 閲覧者以外の 2 人の手札を丸ごと入れ替えても（= 真の副官が入れ替わっても）、
    // 閲覧者が観測できる情報は同じ。よって決定論化で各プレイヤーが副官になる頻度は
    // 統計的に変わらないはず。真の手札に依存していれば頻度が偏る。
    for (const seed of SEEDS.slice(0, 4)) {
      const state = initialState(seed)
      const viewerId = pickAlliedViewerId(state)
      const others = state.players.filter(
        (p) => !p.isNapoleon && p.id !== viewerId
      )
      expect(others).toHaveLength(2)

      const swapped: GameState = {
        ...state,
        players: state.players.map((p) => {
          if (p.id === others[0].id) return { ...p, hand: others[1].hand }
          if (p.id === others[1].id) return { ...p, hand: others[0].hand }
          return p
        }),
      }

      setSeed(seed)
      const freqA = adjutantFrequencies(state, viewerId)
      const freqB = adjutantFrequencies(swapped, viewerId)
      for (const key of new Set([...freqA.keys(), ...freqB.keys()])) {
        expect(
          Math.abs((freqA.get(key) ?? 0) - (freqB.get(key) ?? 0))
        ).toBeLessThan(FREQUENCY_TOLERANCE)
      }
    }
  })

  it('keeps every hand size and the discard size unchanged', () => {
    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      forEachDeterminization(state, (view, _viewer, det) => {
        expect(det.players.map((p) => p.hand.length)).toEqual(
          view.players.map((p) => p.hand.length)
        )
        expect(det.exchangedCards?.length).toBe(view.exchangedCards?.length)
      })
    }
  })

  it('keeps the whole deck intact (no duplicated or lost cards)', () => {
    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      forEachDeterminization(state, (view, _viewer, det) => {
        const allIds = (s: GameState) =>
          [...s.players.flatMap((p) => p.hand), ...(s.exchangedCards ?? [])]
            .map((c) => c.id)
            .sort()
        expect(allIds(det)).toEqual(allIds(view))
      })
    }
  })

  it('places the adjutant card exactly once after determinization', () => {
    for (const seed of SEEDS) {
      const state = initialState(seed)
      setSeed(seed)
      const cardId = adjutantCardIdOf(state)
      forEachDeterminization(state, (_view, _viewer, det) => {
        const count = [
          ...det.players.flatMap((p) => p.hand),
          ...(det.exchangedCards ?? []),
        ].filter((c) => c.id === cardId).length
        expect(count).toBe(1)
      })
    }
  })

  it('draws the solo world at the same rate whether or not the true state is solo', () => {
    // 従来は真の状態が「ソロで指定カードを捨てた」なら山に指定カードが無く、
    // ソロ世界の頻度が 1.0 になっていた（通常の局では約 0.33）。
    for (const seed of SEEDS.slice(0, 4)) {
      const base = initialState(seed)
      const viewerId = pickAlliedViewerId(base)
      const cardId = adjutantCardIdOf(base)
      const napoleon = base.players.find((p) => p.isNapoleon) as Player
      const discards = base.exchangedCards ?? []
      expect(discards.length).toBeGreaterThan(0)

      const holderOf = (s: GameState) =>
        s.players.find((p) => p.hand.some((c) => c.id === cardId))
      const cardInstance = (s: GameState) =>
        [...s.players.flatMap((p) => p.hand), ...(s.exchangedCards ?? [])].find(
          (c) => c.id === cardId
        ) as Card
      const card = cardInstance(base)
      // 指定カードの持ち主と、置き換え先の札を入れ替えた状態を作る（枚数は不変）
      const swapInto = (
        s: GameState,
        targetPlayerId: string | null
      ): GameState => {
        const filler =
          targetPlayerId === null
            ? discards[0]
            : (s.players.find((p) => p.id === targetPlayerId) as Player).hand[0]
        const holder = holderOf(s)
        const inDiscard = (s.exchangedCards ?? []).some((c) => c.id === cardId)
        return {
          ...s,
          players: s.players.map((p) => {
            let hand = p.hand
            if (p.id === holder?.id) {
              hand = hand.map((c) => (c.id === cardId ? filler : c))
            }
            if (p.id === targetPlayerId) {
              hand = hand.map((c) => (c.id === filler.id ? card : c))
            }
            return hand === p.hand ? p : { ...p, hand }
          }),
          exchangedCards: (s.exchangedCards ?? []).map((c) =>
            c.id === filler.id && targetPlayerId === null
              ? card
              : inDiscard && c.id === cardId
                ? filler
                : c
          ),
        }
      }

      // 通常: 指定カードは連合軍候補（閲覧者以外の非ナポレオン）が持つ
      const candidate = base.players.find(
        (p) => !p.isNapoleon && p.id !== viewerId
      ) as Player
      const normal = swapInto(base, candidate.id)
      // ソロ: 指定カードはナポレオンの捨て札にある
      const solo = swapInto(base, null)
      expect(holderOf(normal)?.id).toBe(candidate.id)
      expect(holderOf(solo)).toBeUndefined()
      expect(napoleon.id).not.toBe(viewerId)

      setSeed(seed)
      const soloRate = (state: GameState) =>
        adjutantFrequencies(state, viewerId).get(NO_ADJUTANT) ?? 0
      const normalRate = soloRate(normal)
      const soloStateRate = soloRate(solo)

      expect(Math.abs(normalRate - soloStateRate)).toBeLessThan(
        FREQUENCY_TOLERANCE
      )
      // どちらも「全て一様に配る」ときの約 1/3 より、推定のソロ確率に近い
      expect(normalRate).toBeLessThan(SOLO_RATE_UPPER_BOUND)
      expect(soloStateRate).toBeLessThan(SOLO_RATE_UPPER_BOUND)
    }
  })
})

describe('determinizeNapoleonGameState: adjutant follows the redealt hands', () => {
  it('marks exactly the non-Napoleon holder of the adjutant card after redealing', () => {
    let checkedWithHolder = 0
    let checkedBuried = 0

    for (const seed of SEEDS) {
      const played = initialState(seed)
      // 宣言フェーズ相当の「52 枚が重複なく 4 人の手札 + 伏せ札に分かれた」状態にする。
      // セットアップ後の state.hiddenCards は元の伏せ札（既にナポレオンの手札に
      // 入っているか捨て札）なので、手札と重複しない捨て札で置き換える。
      const state: GameState = {
        ...played,
        hiddenCards: played.exchangedCards ?? [],
      }
      setSeed(seed)
      const cardId = adjutantCardIdOf(state)
      const napoleon = state.players.find((p) => p.isNapoleon) as Player

      for (let i = 0; i < DETERMINIZATIONS_PER_VIEW; i++) {
        const det = determinizeNapoleonGameState(state, napoleon)
        const holders = nonNapoleonHolderIds(det, cardId)

        expect(holders.length).toBeLessThanOrEqual(1)
        expect(adjutantIds(det)).toEqual(holders)
        expect(findPlayer(det, napoleon.id).isAdjutant).toBe(false)
        expect(findPlayer(det, napoleon.id).hand).toEqual(napoleon.hand)
        expect(det.hiddenCards).toHaveLength(state.hiddenCards.length)

        if (holders.length === 1) checkedWithHolder++
        if (det.hiddenCards.some((c) => c.id === cardId)) {
          // 伏せ札に配られた → 副官なし
          expect(adjutantIds(det)).toEqual([])
          checkedBuried++
        }
      }
    }

    // 両方の分岐を実際に通っていること（シード固定なので決定的）
    expect(checkedWithHolder).toBeGreaterThan(0)
    expect(checkedBuried).toBeGreaterThan(0)
  })
})
