/**
 * モンテカルロ木探索（MCTS）実装
 * Monte Carlo Tree Search for Napoleon Game AI
 */

import { random } from '@/lib/utils/rng'
import type { Card, GameState, Player } from '@/types/game'
import { isAdjutantIdentityPublic } from '@/utils/gameUtils'
import {
  assignAdjutantByCardHolder,
  cloneGameState,
  getGameResult,
  getPlayableCards,
  isGameFinished,
  shuffleArray,
  simulateCardPlay,
} from './gameSimulator'
import { selectBestStrategicCard } from './strategicCardEvaluator'
import { inferAdjutant } from './strategies/adjutantInference'

/**
 * MCTSノード構造
 */
export interface MCTSNode {
  // ゲーム状態
  gameState: GameState
  playedCard: Card | null

  // 統計情報
  visits: number
  /**
   * このノード以下で得られた報酬の合計。
   *
   * 旧 `wins`（勝利回数の整数カウント）を置き換えたもの。報酬は 1 回の
   * シミュレーションあたり [0, 1] の実数なので、`totalReward / visits` は
   * 必ず [0, 1] に収まり、UCB1 の exploitation 項として使える。
   */
  totalReward: number

  // ツリー構造
  parent: MCTSNode | null
  children: MCTSNode[]

  // 未展開アクション
  untriedActions: Card[]
}

/**
 * MCTS設定
 */
export interface MCTSConfig {
  simulationCount: number // シミュレーション回数
  explorationConstant: number // UCB1の探索定数（通常√2）
  timeLimit: number // 制限時間（ミリ秒）
  determinizationCount: number // 決定論化回数（不完全情報対応）
}

/**
 * MCTS設定プリセット
 */
export const MCTS_PRESETS = {
  // 高速（モバイル・開発環境）
  fast: {
    simulationCount: 100,
    explorationConstant: Math.sqrt(2),
    timeLimit: 1000, // 1秒
    determinizationCount: 3,
  },
  // 標準（通常プレイ）
  normal: {
    simulationCount: 500,
    explorationConstant: Math.sqrt(2),
    timeLimit: 2000, // 2秒
    determinizationCount: 5,
  },
  // 高精度（難易度高）
  strong: {
    simulationCount: 2000,
    explorationConstant: Math.sqrt(2),
    timeLimit: 5000, // 5秒
    determinizationCount: 10,
  },
} as const

// ===========================
// MCTS メインアルゴリズム
// ===========================

/**
 * MCTS の探索木を構築してルートノードを返す。
 *
 * `monteCarloTreeSearch` から切り出してある。探索統計
 * （`visits` / `totalReward`、つまり UCB1 の exploitation 項）を
 * テストや計測から直接検証できるようにするため。
 *
 * @param gameState 現在のゲーム状態
 * @param player 探索の主体となるプレイヤー（報酬の視点）
 * @param config MCTS設定
 * @returns 展開済みのルートノード
 */
export function buildSearchTree(
  gameState: GameState,
  player: Player,
  config: MCTSConfig
): MCTSNode {
  // ゲーム状態から現在のプレイヤーのプレイ可能なカードを取得
  // determinizationで手札が変更されている可能性があるため
  const currentPlayableCards = getPlayableCards(gameState)

  const rootNode: MCTSNode = {
    gameState,
    playedCard: null,
    visits: 0,
    totalReward: 0,
    parent: null,
    children: [],
    untriedActions: [...currentPlayableCards],
  }

  const startTime = Date.now()
  let simulationCount = 0

  // 制限時間またはシミュレーション回数まで実行
  while (
    simulationCount < config.simulationCount &&
    Date.now() - startTime < config.timeLimit
  ) {
    // 1. Selection（選択）
    let node = selectNode(rootNode, config.explorationConstant)

    // 2. Expansion（展開）
    if (node.untriedActions.length > 0 && node.visits > 0) {
      node = expandNode(node, player)
    }

    // 3. Simulation（シミュレーション）
    const result = simulateGame(node.gameState, player)

    // 4. Backpropagation（逆伝播）
    backpropagate(node, result, player)

    simulationCount++
  }

  return rootNode
}

/**
 * モンテカルロ木探索でカードを選択
 * @param gameState 現在のゲーム状態
 * @param player プレイヤー
 * @param playableCards プレイ可能なカード
 * @param config MCTS設定
 * @param evaluationState 候補を戦略評価で選び直すときに使う状態。
 *   決定論化した状態を探索に渡す場合は、決定論化前のビューを渡すこと
 *   （決定論化した状態の副官フラグは抽選結果であり、確定情報ではないため）
 * @returns 選択されたカード
 */
export function monteCarloTreeSearch(
  gameState: GameState,
  player: Player,
  playableCards: Card[],
  config: MCTSConfig,
  evaluationState: GameState = gameState
): Card {
  if (playableCards.length === 0) {
    throw new Error('No playable cards available')
  }
  if (playableCards.length === 1) {
    return playableCards[0]
  }

  const rootNode = buildSearchTree(gameState, player, config)

  // 最も訪問回数が多い子ノードのアクションを選択
  if (rootNode.children.length === 0) {
    return (
      selectBestStrategicCard(playableCards, evaluationState, player) ||
      playableCards[0]
    )
  }

  // MCTSの候補カードを訪問回数順に取得
  const sortedChildren = rootNode.children.sort((a, b) => b.visits - a.visits)
  const candidateCards = sortedChildren
    .map((child) => child.playedCard)
    .filter((card): card is Card => card !== null)

  if (candidateCards.length === 0) {
    return playableCards[0]
  }

  // 戦略的評価でMCTS候補から最適なカードを選択
  // これにより、副官の弱い絵札ロジックなどが適用される
  // ⚠️ 決定論化した状態ではなく evaluationState で評価する。決定論化した状態の
  // 副官フラグをそのまま渡すと、推定モジュール（adjutantInference）が抽選結果を
  // 「確定副官」と読み、「不明」扱いが迂回される
  const selectedCard = selectBestStrategicCard(
    candidateCards,
    evaluationState,
    player
  )

  if (!selectedCard) {
    // 戦略的選択が失敗した場合は、最も訪問回数が多いカードを使用
    return candidateCards[0]
  }

  return selectedCard
}

// ===========================
// Phase 1: Selection（選択）
// ===========================

/**
 * UCB1アルゴリズムで最適な子ノードを選択
 *
 * 探索定数はハードコードせず `MCTSConfig.explorationConstant` を使う。
 * UCB1 の c は「exploitation ∈ [0, 1]」を前提に校正された値なので、
 * 報酬の正規化と定数の設定は同じ場所で管理できる必要がある。
 */
function selectNode(node: MCTSNode, explorationConstant: number): MCTSNode {
  while (node.untriedActions.length === 0 && node.children.length > 0) {
    node = selectBestChild(node, explorationConstant)
  }
  return node
}

/**
 * UCB1で最良の子ノードを選択
 */
function selectBestChild(node: MCTSNode, c: number): MCTSNode {
  return node.children.reduce((best, child) => {
    const ucb1 = calculateUCB1(child, node.visits, c)
    const bestUCB1 = calculateUCB1(best, node.visits, c)
    return ucb1 > bestUCB1 ? child : best
  })
}

/**
 * UCB1値を計算
 * UCB1 = exploitation + exploration
 *
 * `totalReward` は 1 シミュレーションあたり [0, 1] の報酬の合計なので、
 * `totalReward / visits` は必ず [0, 1] に収まる。探索定数 c = √2 は
 * この前提で校正されており、ここを崩すと探索と活用の比が壊れる。
 */
export function calculateUCB1(
  node: MCTSNode,
  parentVisits: number,
  c: number
): number {
  if (node.visits === 0) return Number.POSITIVE_INFINITY

  const exploitation = node.totalReward / node.visits
  const exploration = c * Math.sqrt(Math.log(parentVisits) / node.visits)
  return exploitation + exploration
}

// ===========================
// Phase 2: Expansion（展開）
// ===========================

/**
 * ノードを展開して新しい子ノードを作成
 */
function expandNode(node: MCTSNode, _player: Player): MCTSNode {
  if (node.untriedActions.length === 0) return node

  // 未試行のアクションを1つ選択
  const action = node.untriedActions.pop()
  if (!action) return node

  // 現在のゲーム状態から現在のプレイヤーを取得
  const currentPlayer =
    node.gameState.players[node.gameState.currentPlayerIndex]

  // 新しいゲーム状態をシミュレート
  const newGameState = simulateCardPlay(
    node.gameState,
    currentPlayer.id,
    action
  )

  // 次のプレイヤーのプレイ可能なカードを取得
  const nextPlayableCards = getPlayableCards(newGameState)

  // 子ノードを作成
  const childNode: MCTSNode = {
    gameState: newGameState,
    playedCard: action,
    visits: 0,
    totalReward: 0,
    parent: node,
    children: [],
    untriedActions: [...nextPlayableCards],
  }

  node.children.push(childNode)
  return childNode
}

// ===========================
// Phase 3: Simulation（シミュレーション）
// ===========================

/**
 * ゲーム終了までシミュレートし、ナポレオン側から見た報酬 [0, 1] を返す
 */
function simulateGame(gameState: GameState, _currentPlayer: Player): number {
  let state = cloneGameState(gameState)

  // ゲーム終了までプレイアウト
  const maxIterations = 100 // 無限ループ防止
  let iterations = 0

  while (!isGameFinished(state) && iterations < maxIterations) {
    const currentPlayer = state.players[state.currentPlayerIndex]
    const playableCards = getPlayableCards(state, currentPlayer.id)

    if (playableCards.length === 0) {
      break
    }

    // カード選択（ヒューリスティック50% + ランダム50%）
    const selectedCard = selectCardForSimulation(
      playableCards,
      state,
      currentPlayer
    )

    // カードをプレイ
    state = simulateCardPlay(state, currentPlayer.id, selectedCard)

    iterations++
  }

  // ゲーム結果を取得（ナポレオン側から見た [0, 1] の報酬）
  return getGameResult(state).napoleonReward
}

// ===========================
// Phase 4: Backpropagation（逆伝播）
// ===========================

/**
 * シミュレーション結果を逆伝播
 *
 * 旧実装は「勝ったら wins++」だったため、ナポレオン勝率が低いロールアウトでは
 * ほぼ全ノードの exploitation が 0 で並び、UCB1 が探索項だけで動いていた。
 * 報酬（[0, 1] の実数）を積むことで負け局同士・勝ち局同士にも順序がつく。
 */
function backpropagate(
  node: MCTSNode,
  napoleonSideReward: number,
  player: Player
): void {
  const reward = rewardForPlayer(player, napoleonSideReward)
  let currentNode: MCTSNode | null = node

  while (currentNode !== null) {
    currentNode.visits++
    currentNode.totalReward += reward
    currentNode = currentNode.parent
  }
}

/**
 * このプレイヤーの視点での報酬 [0, 1] を返す。
 *
 * ナポレオン側はそのまま、連合軍側は 1 - x（ゼロサム）。
 */
export function rewardForPlayer(
  player: Player,
  napoleonSideReward: number
): number {
  if (player.isNapoleon || player.isAdjutant) {
    return napoleonSideReward
  }
  return 1 - napoleonSideReward
}

// ===========================
// ヒューリスティックと組み合わせたシミュレーション
// ===========================

/**
 * シミュレーション用のカード選択
 * 常に戦略的ヒューリスティック評価を使用してシミュレーションの質を向上
 */
function selectCardForSimulation(
  cards: Card[],
  state: GameState,
  player: Player
): Card {
  if (cards.length === 0) {
    throw new Error('No cards available for simulation')
  }
  if (cards.length === 1) {
    return cards[0]
  }

  // 常に戦略的カード選択を使用（シミュレーションの質を向上）
  const selected = selectBestStrategicCard(cards, state, player)
  return selected || cards[0]
}

// ===========================
// Determinization（不完全情報対応）
// ===========================

/**
 * Determinizationを使ってカードを選択
 * 複数回のMCTS実行して投票で決定
 */
export function selectCardWithDeterminization(
  gameState: GameState,
  player: Player,
  playableCards: Card[],
  config: MCTSConfig
): Card {
  if (playableCards.length === 0) {
    throw new Error('No playable cards available')
  }
  if (playableCards.length === 1) {
    return playableCards[0]
  }

  // MCTSは現在のプレイヤーに対してのみ実行される
  const currentPlayer = gameState.players[gameState.currentPlayerIndex]
  if (currentPlayer.id !== player.id) {
    throw new Error(
      `MCTS can only be used for current player. Expected: ${currentPlayer.id}, Got: ${player.id}`
    )
  }

  const cardVotes = new Map<string, number>()

  // 複数回の手札配置でMCTSを実行
  for (let i = 0; i < config.determinizationCount; i++) {
    // ランダムに他プレイヤーの手札を配置
    const determinizedState = determinizeGameState(gameState, player)

    // MCTSで最適なカードを選択
    const selectedCard = monteCarloTreeSearch(
      determinizedState,
      player,
      playableCards,
      {
        ...config,
        determinizationCount: 1, // 再帰的なDeterminizationを防ぐ
      },
      gameState
    )

    // 投票
    cardVotes.set(selectedCard.id, (cardVotes.get(selectedCard.id) || 0) + 1)
  }

  // 最も多く選ばれたカードを返す
  let bestCard = playableCards[0]
  let maxVotes = 0

  for (const card of playableCards) {
    const votes = cardVotes.get(card.id) || 0
    if (votes > maxVotes) {
      maxVotes = votes
      bestCard = card
    }
  }

  return bestCard
}

/**
 * ゲーム状態を決定論化（他プレイヤーの手札をランダム配置）
 *
 * 未知のカードの山 = 他プレイヤーの手札 + （閲覧者がナポレオン以外なら）ナポレオンの捨て札。
 * 捨て札を山に入れないと、一人ナポレオンで指定カードを捨てた局では指定カードが山に
 * 存在せず、決定論化が毎回「副官なし」になって真の状態が漏れる。
 * AI は捨て札の中身を見ていない前提なので、山に混ぜてシャッフルするだけにする。
 *
 * 副官未公開で閲覧者が副官でもナポレオンでもない（ナポレオンも公開まで副官を知らない）
 * 場合、指定カードの持ち主は一様に配らず、inferAdjutant の確率で先に抽選して置く
 * （ソロ世界はナポレオンの手札か捨て札）。一様配布だとソロ世界が約 33% 引かれ、
 * 推定モジュールの約 18% と食い違うため。
 *
 * 配り直した後、副官の正体も配り直した手札に合わせて推定配置する
 * （inferAdjutantForDeterminization）。テストから不変条件を検証するため export。
 */
export function determinizeGameState(
  gameState: GameState,
  observingPlayer: Player
): GameState {
  const newState = cloneGameState(gameState)

  const observerIsNapoleon =
    newState.players.find((p) => p.id === observingPlayer.id)?.isNapoleon ===
    true

  // 閲覧者がナポレオン以外なら、捨て札は未知のカード（山に混ぜる）
  const discardCount = observerIsNapoleon
    ? 0
    : (newState.exchangedCards?.length ?? 0)

  // 未知のカードを取得（他プレイヤーの手札 + 捨て札）
  const unknownCards = getAllUnknownCards(newState, observingPlayer)

  // 指定カードの持ち主を先に抽選し、山から取り除いて持ち主の枠へ先置きする
  const reservation = reserveAdjutantCard(
    gameState,
    newState,
    observingPlayer,
    unknownCards,
    discardCount
  )
  const pool = reservation
    ? unknownCards.filter((c) => c.id !== reservation.card.id)
    : unknownCards

  // シャッフル
  const shuffled = shuffleArray(pool)

  // 他プレイヤーにランダムに配布（手札枚数は決定論化前後で不変）
  let cardIndex = 0
  for (const player of newState.players) {
    if (player.id === observingPlayer.id) continue

    const reserved = reservation?.slot === player.id
    const handSize = player.hand.length - (reserved ? 1 : 0)
    const dealt = shuffled.slice(cardIndex, cardIndex + handSize)
    cardIndex += handSize
    if (reserved && reservation) {
      dealt.splice(
        Math.floor(random() * (dealt.length + 1)),
        0,
        reservation.card
      )
    }
    player.hand = dealt
  }

  // 残りは捨て札（枚数は元の exchangedCards と同じ）
  if (discardCount > 0) {
    const reservedInDiscard = reservation?.slot === DISCARD_SLOT
    const dealt = shuffled.slice(
      cardIndex,
      cardIndex + discardCount - (reservedInDiscard ? 1 : 0)
    )
    if (reservedInDiscard && reservation) dealt.push(reservation.card)
    newState.exchangedCards = dealt
  }

  inferAdjutantForDeterminization(newState, observingPlayer)

  return newState
}

/** 指定カードの置き場所が捨て札であることを示す内部キー（プレイヤー ID とは衝突しない） */
const DISCARD_SLOT = '__discard__'

interface AdjutantCardReservation {
  card: Card
  /** 置き先: プレイヤー ID または DISCARD_SLOT */
  slot: string
}

/**
 * 指定カードの持ち主を inferAdjutant の確率で抽選する
 *
 * 抽選しない場合（null）: 副官が公開済み / 閲覧者が副官 / 指定カードが不明 /
 * 指定カードが山に無い（場に出た・閲覧者の手札・閲覧者ナポレオンの捨て札など確定済み）。
 * 候補は「手札が 1 枚以上ある他プレイヤー」と「ソロ（ナポレオンの手札か捨て札、枚数比）」。
 * 閲覧者視点のビュー（view）だけから推定するので、他人の手札は読まない。
 */
function reserveAdjutantCard(
  view: GameState,
  newState: GameState,
  observingPlayer: Player,
  unknownCards: Card[],
  discardCount: number
): AdjutantCardReservation | null {
  if (isAdjutantIdentityPublic(newState)) return null

  const observer = newState.players.find((p) => p.id === observingPlayer.id)
  if (!observer || observer.isAdjutant) return null

  const card =
    newState.napoleonDeclaration?.adjutantCard ?? newState.napoleonCard
  if (!card) return null
  const target = unknownCards.find((c) => c.id === card.id)
  if (!target) return null

  const inference = inferAdjutant(view, observingPlayer.id)
  const handSizes = new Map(newState.players.map((p) => [p.id, p.hand.length]))

  const options: { slot: string; weight: number }[] = []
  for (const player of newState.players) {
    if (player.id === observer.id || player.isNapoleon) continue
    if ((handSizes.get(player.id) ?? 0) <= 0) continue
    const weight = inference.probabilities[player.id] ?? 0
    if (weight > 0) options.push({ slot: player.id, weight })
  }

  // ソロ: ナポレオンの手札 or 捨て札（枚数比）。閲覧者ナポレオンのときは山に指定カードが
  // 無い（自分の手札/捨て札で確定）のでここには来ない
  const napoleon = newState.players.find((p) => p.isNapoleon)
  if (
    napoleon &&
    napoleon.id !== observer.id &&
    inference.soloProbability > 0
  ) {
    const napoleonHand = handSizes.get(napoleon.id) ?? 0
    const slotTotal = napoleonHand + discardCount
    if (slotTotal > 0) {
      if (napoleonHand > 0) {
        options.push({
          slot: napoleon.id,
          weight: (inference.soloProbability * napoleonHand) / slotTotal,
        })
      }
      if (discardCount > 0) {
        options.push({
          slot: DISCARD_SLOT,
          weight: (inference.soloProbability * discardCount) / slotTotal,
        })
      }
    }
  }

  const total = options.reduce((sum, o) => sum + o.weight, 0)
  if (total <= 0) return null

  let roll = random() * total
  for (const option of options) {
    roll -= option.weight
    if (roll < 0) return { card: target, slot: option.slot }
  }
  return { card: target, slot: options[options.length - 1].slot }
}

/**
 * 決定論化後の状態で副官（isAdjutant）を配り直した手札と整合させる
 *
 * なぜ必要か:
 *   本番の AI はマスク済みビュー（maskAdjutantIdentityForPlayer）で思考する。
 *   副官指定カードが場に出るまでは閲覧者本人以外の isAdjutant が false なので、
 *   そのままシミュレーションすると誰も副官にならず、得点計算
 *   （gameSimulator.getNapoleonFaceCardsWon）も報酬（rewardForPlayer）も
 *   「ナポレオン 1 人 vs 3 人」として評価されてしまう。
 *   決定論化では手札を仮定しているので、副官も「その仮定の世界で指定カードを
 *   持つ人」として置き直すのが整合的。
 *
 * 場合分け:
 *   - 副官が公開済み → 何もしない（ビューに真の値が入っている）
 *   - 閲覧者自身が副官 → 何もしない（本人は自分が副官だと知っている。
 *     指定カードは閲覧者の手札にあり、他プレイヤーに副官はいない）
 *   - それ以外（閲覧者がナポレオンの場合を含む。ナポレオンも公開まで副官を知らない）
 *     → 配り直した手札（または未完了トリック）で指定カードを持つ
 *       ナポレオン以外のプレイヤーを副官にし、他は false にする。
 *
 * 指定カードが誰の手札にもない場合（ナポレオンの手札に配られた・閲覧者ナポレオンが
 * 自分で持っている・ナポレオンの捨て札にある等）は「副官なし（一人ナポレオン）」
 * として扱い、誰にも isAdjutant を立てない。ナポレオン本人には立てない
 * （gameLogic.setAdjutant の注意書き参照）。soloNapoleon はシミュレーション内で
 * 参照されないため変更しない。
 */
function inferAdjutantForDeterminization(
  state: GameState,
  observingPlayer: Player
): void {
  if (isAdjutantIdentityPublic(state)) return

  const observer = state.players.find((p) => p.id === observingPlayer.id)
  if (observer?.isAdjutant) return

  // 宣言側の記録を優先し、無ければ互換用の napoleonCard を使う（setAdjutant は両方に書く）
  const adjutantCardId =
    state.napoleonDeclaration?.adjutantCard?.id ?? state.napoleonCard?.id

  // 指定カードが不明なら推定のしようがないので、ビューの値をそのまま使う
  if (adjutantCardId === undefined) return

  assignAdjutantByCardHolder(state, adjutantCardId, observingPlayer.id)
}

/**
 * 未知のカード（他プレイヤーの手札 + 閲覧者がナポレオン以外なら捨て札）を取得
 */
function getAllUnknownCards(state: GameState, observingPlayer: Player): Card[] {
  const unknownCards: Card[] = []

  for (const player of state.players) {
    if (player.id === observingPlayer.id) continue
    unknownCards.push(...player.hand)
  }

  // ナポレオンの捨て札は、閲覧者がナポレオン本人でなければ未知
  const observer = state.players.find((p) => p.id === observingPlayer.id)
  if (!observer?.isNapoleon) {
    unknownCards.push(...(state.exchangedCards ?? []))
  }

  return unknownCards
}
