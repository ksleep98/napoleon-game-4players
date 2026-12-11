export const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'] as const

// Suit enumeration for better readability
export enum SUIT_ENUM {
  SPADES = 'spades',
  HEARTS = 'hearts',
  DIAMONDS = 'diamonds',
  CLUBS = 'clubs',
}

export const RANKS = [
  'A',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  'J',
  'Q',
  'K',
] as const

import type { Card, Rank, Suit } from '@/types/game'

// ナポレオンゲームでのカードの強さ（数字が大きいほど強い）
export const CARD_VALUES: Record<Rank, number> = {
  A: 14, // エース（最強）
  K: 13,
  Q: 12,
  J: 11,
  '10': 10,
  '9': 9,
  '8': 8,
  '7': 7,
  '6': 6,
  '5': 5,
  '4': 4,
  '3': 3,
  '2': 2, // 最弱
}

// スートの優先順位（スペード > ハート > ダイヤ > クラブ）
export const SUIT_ORDER: Record<Suit, number> = {
  spades: 4,
  hearts: 3,
  diamonds: 2,
  clubs: 1,
}
// Card-specific constants
export const SUIT_SYMBOLS = {
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
  spades: '♠',
} as const

// Suit name parts as constants
export const SUIT_NAME_PARTS = {
  clubs: 'クラブ',
  diamonds: 'ダイヤ',
  hearts: 'ハート',
  spades: 'スペード',
} as const

export const SUIT_NAMES = {
  clubs: `♣ ${SUIT_NAME_PARTS.clubs}`,
  diamonds: `♦ ${SUIT_NAME_PARTS.diamonds}`,
  hearts: `♥ ${SUIT_NAME_PARTS.hearts}`,
  spades: `♠ ${SUIT_NAME_PARTS.spades}`,
} as const

export const SUIT_COLORS = {
  hearts: 'text-red-600',
  diamonds: 'text-red-500',
  clubs: 'text-black',
  spades: 'text-black',
} as const

export const SUIT_DISPLAY_COLORS = {
  spades: 'text-gray-900 font-bold',
  hearts: 'text-red-700 font-bold',
  diamonds: 'text-red-500 font-bold',
  clubs: 'text-gray-600 font-bold',
} as const

export const SUIT_TEXT_COLORS = {
  clubs: 'text-gray-800',
  diamonds: 'text-red-500',
  hearts: 'text-red-500',
  spades: 'text-gray-800',
} as const

// Card rank constants
export const CARD_RANKS = {
  ACE: 'A',
  KING: 'K',
  QUEEN: 'Q',
  JACK: 'J',
  TEN: '10',
  NINE: '9',
  EIGHT: '8',
  SEVEN: '7',
  SIX: '6',
  FIVE: '5',
  FOUR: '4',
  THREE: '3',
  TWO: '2',
} as const

// Special cards
export const SPECIAL_CARDS = {
  MIGHTY_SUIT: SUIT_ENUM.SPADES,
  MIGHTY_RANK: CARD_RANKS.ACE,
  HEART_QUEEN_SUIT: SUIT_ENUM.HEARTS,
  HEART_QUEEN_RANK: CARD_RANKS.QUEEN,
  SAME_TWO_RANK: CARD_RANKS.TWO,
  JACK_RANK: CARD_RANKS.JACK,
} as const

// Game strength values
export const CARD_STRENGTH = {
  MIGHTY: 1000,
  TRUMP_JACK: 900,
  COUNTER_JACK: 800,
  TRUMP_BASE: 700,
  LEADING_BASE: 600,
  OTHER_BASE: 0,
} as const

// Counter suit mapping
export const COUNTER_SUITS = {
  [SUIT_ENUM.SPADES]: SUIT_ENUM.CLUBS,
  [SUIT_ENUM.CLUBS]: SUIT_ENUM.SPADES,
  [SUIT_ENUM.HEARTS]: SUIT_ENUM.DIAMONDS,
  [SUIT_ENUM.DIAMONDS]: SUIT_ENUM.HEARTS,
} as const
// Game phases
export const GAME_PHASES = {
  SETUP: 'setup',
  DEALING: 'dealing',
  NAPOLEON: 'napoleon',
  ADJUTANT: 'adjutant',
  EXCHANGE: 'card_exchange',
  PLAYING: 'playing',
  FINISHED: 'finished',
} as const

// Node.js 実行環境（文字列リテラル直書きを避けるため定数化）
export const NODE_ENVIRONMENTS = {
  DEVELOPMENT: 'development',
  TEST: 'test',
  PRODUCTION: 'production',
} as const

// Player roles
export const PLAYER_ROLES = {
  NAPOLEON: 'Napoleon',
  ADJUTANT: 'Adjutant',
  CITIZEN: 'Citizen',
  ALLIED_FORCES: 'Allied Forces',
} as const

// 役職を兼任するプレイヤー（一人ナポレオン）のラベル区切り。
// 単純に連結すると "NapoleonAdjutant" になってしまうため必ずこれで繋ぐ
export const ROLE_LABEL_SEPARATOR = ' / '

// 一人ナポレオン（副官指定カードが埋め札にあり、副官が成立しなかった状態）の表示ラベル
export const SOLO_NAPOLEON_LABELS = {
  BADGE: 'Solo Napoleon',
  TEAM_NOTE: 'Adjutant card was buried - Napoleon plays alone (1 vs 3)',
  ROLE_SUFFIX: ' (Solo)',
} as const

// 副官「指定カード」のラベル
// 公開情報である「どのカードが指定されたか」を指す。
// 秘匿情報である「誰が副官か」と取り違えられないよう、必ず Card を明記する
export const ADJUTANT_CARD_LABEL = `${PLAYER_ROLES.ADJUTANT} Card`

// 競り（GAME_PHASES.NAPOLEON）中の表示ラベル。
// この時点の宣言はまだ上乗せされうる暫定値で、ナポレオン・副官・連合軍の
// いずれも確定していない。確定した宣言・チームと同じ見た目にしないこと
export const BIDDING_LABELS = {
  SECTION_TITLE: 'Current Highest Bid',
  BID_BY: 'Highest bid by:',
  UNDECIDED_NOTE: 'Bidding in progress - teams are not decided yet',
} as const

export const GAME_CONFIG = {
  PLAYERS_COUNT: 4,
  CARDS_PER_PLAYER: 12, // 52枚（Joker除外）から4人に12枚ずつ配って残り4枚
  TOTAL_CARDS_USED: 52, // Jokerを除外した52枚使用
  HIDDEN_CARDS: 4,
  TARGET_FACE_CARDS: 13, // ナポレオンが取る必要がある絵札数
} as const

// ナポレオン宣言（絵札数）の表示ラベル。
// 型のフィールド名が `targetTricks` であるためトリック数と誤解されやすいが、
// 実体は「取る予定の絵札数（10〜A の 20 枚中）」なので、
// 画面には必ず face cards であることが分かる語を出す
export const DECLARATION_LABELS = {
  DECLARED: 'Declared',
  FACE_CARDS: 'face cards',
  PROGRESS: 'Face cards toward declaration',
  // 「あと何枚」を両陣営の視点で出す。連合軍は達成枚数ではなく
  // 「あと何枚奪えば阻止できるか」が知りたいため、残り枚数を必ず併記する
  NEEDS: 'needs', // Napoleon（単数）
  NEED: 'need', // Allied Forces（複数）
  MORE: 'more',
  SEPARATOR: ' · ',
  NAPOLEON_MET: 'declaration met',
  ALLIANCE_MET: 'declaration blocked',
} as const

export const NAPOLEON_RULES = {
  TARGET_FACE_CARDS: 13, // 絵札（10〜A）の最低獲得枚数
  TOTAL_FACE_CARDS: 20, // 場に存在する絵札の総数（10, J, Q, K, A × 4スート）
  NAPOLEON_BONUS: 100,
  BASE_POINTS: 10,
  ADJUTANT_BONUS: 50,
} as const

// Winner team constants
export const WINNER_TEAMS = {
  NAPOLEON: 'napoleon',
  CITIZEN: 'citizen',
} as const

// AI が閲覧者視点で推定した各プレイヤーの陣営（src/lib/ai/strategies/adjutantInference.ts）。
// 副官の正体は公開まで秘匿されるため、「確定」と「推定」と「不明」を区別する。
export const TEAM_STANCES = {
  NAPOLEON_TEAM: 'napoleon_team', // ナポレオン本人・副官（確定または推定）
  ALLIANCE: 'alliance', // 連合軍（確定、または副官である可能性が十分低い）
  UNKNOWN: 'unknown', // どちらとも言えない
} as const

// 手番（座席順）を意識した AI 判断のパターン番号（src/lib/ai/strategies/turnOrder.ts）。
// どのパターンが発火したかを追えるよう、判断結果に載せて返す。
export const TURN_ORDER_PATTERNS = {
  // フォロー時（2〜4番手）
  DUMP_FACE_TO_ALLY: 1, // 後ろが全員味方・今は味方が勝ち → 絵札を流す
  WIN_CHEAPLY_BEHIND_ALLIES: 2, // 後ろが全員味方・今は敵が勝ち → 最弱の勝ち札で取る
  COVER_OR_DISCARD_ALLY_WINNING: 3, // 後ろに敵・今は味方が勝ち → 確保 or 弱い札を捨てる
  WIN_SAFELY_OR_DISCARD: 4, // 後ろに敵・今は敵が勝ち → 確実に勝てる札のみ取る
  UNKNOWN_AS_ENEMY: 5, // 後ろの「不明」は敵として扱う（1〜4 の分類に反映）
  // リード時（1番手）
  LEAD_TO_DRAW_FACE_CARDS: 6, // ナポレオン側・2番手が味方 → 絵札を引き出すリード
  AVOID_FACE_SUIT_LEAD: 7, // 連合軍・ナポレオンが4番手 → 絵札を含むスートのリードを避ける
  // リード権（フォロー時に勝てる札があるとき）
  SKIP_LEAD_RIGHT: 8, // 味方の後ろに敵が2人残る → リード権を取りにいかない
  TAKE_LEAD_RIGHT: 9, // 味方が4番手になる → リード権を取りにいく
} as const

export type TurnOrderPattern =
  (typeof TURN_ORDER_PATTERNS)[keyof typeof TURN_ORDER_PATTERNS]

// 「自分が勝って次をリードしたとき」の座席順から見たリード権の価値
export const LEAD_RIGHT_VALUES = {
  POSITIVE: 'positive', // 味方が最後（4番手）になる → 価値が高い
  NEGATIVE: 'negative', // 味方の後ろに敵が2人残る → 価値が低い
  NEUTRAL: 'neutral',
} as const

export type LeadRightValue =
  (typeof LEAD_RIGHT_VALUES)[keyof typeof LEAD_RIGHT_VALUES]

// 手番判断の数値（控えめに保つ。既存の AI 閾値は変更しない）
export const TURN_ORDER_THRESHOLDS = {
  // この枚数以下の絵札しか場に無いトリックは「絵札が少ない」とみなし、
  // リード権の価値だけで取る/見送るを決めてよい
  LOW_FACE_CARD_TRICK_MAX: 1,
  // 味方の勝ち札を強い札でかぶせて確保する価値があるトリックの最低絵札数
  COVER_MIN_FACE_CARDS_IN_TRICK: 1,
  // 絵札を引き出すリードの対象スートに必要な、未出の絵札の最低枚数
  LEAD_SUIT_MIN_REMAINING_FACE_CARDS: 2,
  // 次リード時の座席（リード者を1番手としたときの 2 / 4 番手）
  SECOND_SEAT: 2,
  LAST_SEAT: 4,
} as const

// Game room status constants
export const GAME_ROOM_STATUS = {
  WAITING: 'waiting',
  PLAYING: 'playing',
  FINISHED: 'finished',
} as const

// Connection state constants
export const CONNECTION_STATES = {
  CONNECTING: 'CONNECTING',
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
  SUBSCRIBED: 'SUBSCRIBED',
  CHANNEL_ERROR: 'CHANNEL_ERROR',
  TIMED_OUT: 'TIMED_OUT',
} as const

// Session error messages
export const SESSION_ERRORS = {
  NOT_FOUND: 'Session not found',
  EXPIRED: 'Session expired',
  REQUIRED: 'Player ID and name are required',
  INVALID_PLAYER_ID: 'Invalid player ID',
  INVALID_PLAYER_NAME: 'Invalid player name',
  RATE_LIMITED: 'Rate limit exceeded',
  /** 既に他人が使っている playerId でセッションを作ろうとした */
  PLAYER_ID_TAKEN: 'Player ID is already in use',
} as const

// セッション発行のレート制限
export const SESSION_RATE_LIMIT = { MAX: 10, WINDOW_MS: 60000 } as const

// プレイヤー名の最大長
export const PLAYER_NAME_MAX_LENGTH = 50

// 1秒あたりのミリ秒数（秒/ミリ秒の変換にマジックナンバーを書かないため）
export const MILLISECONDS_PER_SECOND = 1000

/**
 * セッションのアイドルタイムアウト（ミリ秒／2時間）
 *
 * スライディング期限:
 * 認可が成功するたびに「最後の操作時刻 + この時間」へ期限が延長される。
 * したがって操作し続けている限り失効せず、無操作がこの時間続くと失効する。
 */
export const SESSION_DURATION_MS = 7200000

// セッションクッキーの Max-Age（秒）。ペイロードの expiresAt と必ず一致させる
export const SESSION_MAX_AGE_SECONDS =
  SESSION_DURATION_MS / MILLISECONDS_PER_SECOND

/**
 * セッションクッキー再発行の最短間隔（ミリ秒／5分）
 *
 * 全 Server Action の応答に Set-Cookie を付けないための閾値。
 * 「残り寿命 < SESSION_DURATION_MS - SESSION_RENEW_INTERVAL_MS」
 * （＝前回発行から5分以上経過）のときだけ延長する。
 * 実効アイドルタイムアウトは 1時間55分〜2時間の範囲になる。
 */
export const SESSION_RENEW_INTERVAL_MS = 300000

// Supabase Realtime broadcast event names
export const BROADCAST_EVENTS = {
  GAME_UPDATED: 'game-updated',
} as const

// Game ID prefixes for mode detection
export const GAME_ID_PREFIXES = {
  MULTIPLAYER: 'game_',
  AI: 'ai_game_',
} as const

// Default player info for AI game quick start
export const AI_GAME_DEFAULTS = {
  PLAYER_ID: 'player_1',
  PLAYER_NAME: 'You',
} as const

// 認可（Server Action）エラーメッセージ
export const AUTH_ERRORS = {
  SESSION_REQUIRED: 'Authentication required',
  FORBIDDEN_PLAYER: 'Not authorized to act as this player',
  NOT_A_PARTICIPANT: 'Not a participant of this game',
  NOT_A_ROOM_MEMBER: 'Not a member of this room',
} as const

// 他プレイヤーの手札をマスクする際のダミーカード定義
export const MASKED_CARD = {
  ID_PREFIX: 'masked_',
  HIDDEN_PILE_OWNER: 'hidden',
  SUIT: 'spades',
  RANK: 'A',
  VALUE: 0,
} as const

// 機械学習データ収集のレート制限（Server Action 経由の呼び出しのみ）
export const ML_RATE_LIMITS = {
  RECORD_MOVE: { MAX: 120, WINDOW_MS: 60000 },
  UPDATE_RESULT: { MAX: 20, WINDOW_MS: 60000 },
  STATS: { MAX: 30, WINDOW_MS: 60000 },
} as const

// 機械学習データの入力検証エラーメッセージ
export const ML_VALIDATION_ERRORS = {
  INVALID_GAME_ID: 'Invalid game ID',
  INVALID_PLAYER_ID: 'Invalid player ID',
  INVALID_TRICK_NUMBER: 'Invalid trick number',
  INVALID_CARD_COLLECTION: 'Invalid card collection',
  INVALID_SELECTED_CARD: 'Invalid selected card',
  INVALID_GAME_RESULT: 'Invalid game result',
  INVALID_SCORES: 'Invalid player scores',
} as const

// 機械学習データの入力検証境界値
export const ML_VALIDATION_LIMITS = {
  MAX_TRICK_NUMBER: 20,
  MAX_HAND_SIZE: 16,
  MAX_TABLE_CARDS: 4,
  MAX_SCORE_ENTRIES: 8,
} as const

// 機械学習データのゲーム結果ラベル
export const ML_GAME_RESULTS = {
  NAPOLEON_WIN: 'napoleon_win',
  ALLIED_WIN: 'allied_win',
} as const

// Jokerを除外した52枚のトランプカードデッキを生成（スペード・ハート・ダイヤ・クラブ各13枚）
export const createDeck = (): Card[] => {
  const deck: Card[] = []

  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({
        id: `${suit}-${rank}`,
        suit,
        rank,
        value: CARD_VALUES[rank],
      })
    }
  }

  return deck
}

// 使用する48枚のカード（通常は2のカードを除く）
export const createGameDeck = (): Card[] => {
  return createDeck().filter((card) => card.rank !== CARD_RANKS.TWO)
}

// 絵札（10、J、Q、K、A）かどうかを判定
export const isFaceCard = (card: Card): boolean => {
  const faceCards: Rank[] = [
    CARD_RANKS.TEN,
    CARD_RANKS.JACK,
    CARD_RANKS.QUEEN,
    CARD_RANKS.KING,
    CARD_RANKS.ACE,
  ]
  return faceCards.includes(card.rank)
}

// カード配列から絵札の数を数える
export const countFaceCards = (cards: Card[]): number => {
  return cards.filter(isFaceCard).length
}

// Action Types for State Management
export const ACTION_TYPES = {
  // Game Context Actions
  GAME: {
    SET_LOADING: 'SET_LOADING',
    SET_ERROR: 'SET_ERROR',
    SET_GAME_STATE: 'SET_GAME_STATE',
    SET_INITIALIZED: 'SET_INITIALIZED',
    RESET_ERROR: 'RESET_ERROR',
    RESET_STATE: 'RESET_STATE',
  },
  // Napoleon Selector Actions
  NAPOLEON_SELECTOR: {
    SET_SELECTED_CARD: 'SET_SELECTED_CARD',
    SET_SELECTED_TRICKS: 'SET_SELECTED_TRICKS',
    SET_SELECTED_SUIT: 'SET_SELECTED_SUIT',
    RESET_TO_MIN_DECLARATION: 'RESET_TO_MIN_DECLARATION',
  },
  // Adjutant Selector Actions
  ADJUTANT_SELECTOR: {
    SET_SELECTED_CARD: 'SET_SELECTED_CARD',
    SET_VIEW_MODE: 'SET_VIEW_MODE',
  },
  // Player Session Actions
  PLAYER_SESSION: {
    INITIALIZE_PLAYER: 'INITIALIZE_PLAYER',
    SET_SESSION_FROM_SECURE: 'SET_SESSION_FROM_SECURE',
    CLEAR_PLAYER: 'CLEAR_PLAYER',
  },
} as const
