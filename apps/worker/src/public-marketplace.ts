import {
  calculateSettlement,
  DEFAULT_MARKETPLACE_SETTINGS,
  gameRoomWalletKind,
  isCancelledOrExpiredRoom,
  isCreatorCancellableRoom,
  isFundedWalletKind,
  isMarketplaceGame,
  MATCHMAKING_WAITING_SECONDS,
  parseEntryChoice,
  parseLudoRoomOptions,
  validateMarketplaceSettings,
  type MarketplaceSettings,
} from './marketplace';
import { moneyActivationRecorded, moneyEligibilityError, type ActivationEnv } from './activation';
import { isLudoTier, type LudoTier } from '@dire-bet/engines/ludo';
import {
  DEFAULT_PRACTICE_BOT_SETTINGS,
  ludoHousePlayer,
  ludoTierForBot,
  ludoTierForStake,
  parsePracticeBotSettings,
  planOrganicLudoTables,
  practiceBudgetRemaining,
  type PracticeBotSettings,
  type PracticeGame,
} from './practice-bots';

type RoomGame = 'xo' | 'ludo' | 'checkers' | 'poker';
type PublicStatus = 'WAITING' | 'FULL' | 'STARTING' | 'IN_PROGRESS' | 'SETTLING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';
type MarketEnv = ActivationEnv & { GAME_ROOM: DurableObjectNamespace; SESSION_SECRET?: string; SIMULATED_WALLET_ENABLED?: string };
type RoomRow = {
  id: string; code: string; game_id: RoomGame; creator_id: number; creator_name: string; status: PublicStatus;
  capacity: number; player_count: number; entry_credits: number; options_json: string; created_at: number;
  expires_at: number; commission_bps: number; match_id: string | null; pool_tenths: number; game_ready: number;
  fee_tenths: number; payout_tenths: number; winner: number | null; wallet_kind: 'demo' | 'real' | 'free';
  is_practice: number; bot_id: number | null;
};
type PlayerRow = { user_id: number; display_name: string; seat: number; reserved_units: number };
type MarketPlayer = { name: string; avatar: string; avatarUrl: string; seat: number };
type MarketRoom = {
  id: string; code: string; gameId: RoomGame; creatorName: string; creatorAvatar: string; creatorAvatarUrl: string;
  players: MarketPlayer[]; playerCount: number; capacity: number; entryCredits: number;
  poolCredits: number; payoutCredits: number;
  mode: string; options: Record<string, unknown>; status: PublicStatus; createdAt: number; expiresAt: number;
  matchId: string | null; winner: number | null; walletKind: 'demo' | 'real' | 'free'; viewerSeat?: number; viewerIsCreator?: boolean;
  isPractice: boolean; practiceSkill: number; practiceTier?: LudoTier;
};

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const marketId = 'public-room-marketplace';

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function roomCode(): string {
  let value = '';
  while (value.length < 6) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < Math.floor(256 / alphabet.length) * alphabet.length) value += alphabet[byte % alphabet.length];
      if (value.length === 6) break;
    }
  }
  return value;
}

function safeOptions(gameId: RoomGame, input: unknown): Record<string, unknown> | null {
  if (gameId === 'ludo') return parseLudoRoomOptions(input);
  if (input && typeof input === 'object' && Object.keys(input).length > 0) return null;
  return {};
}

function credits(tenths: number): number { return Math.round(tenths) / 10; }

const PRACTICE_IDLE_MS = 5 * 60_000;
const PRACTICE_RECYCLE_WINDOW_MS = 25_000;

export class Matchmaker {
  private moneyActive = false;
  private moneyActiveReal = false;
  private schemaReady = false;
  private lastHumanSeenAt = 0;
  private lastPracticeGame: PracticeGame | null = null;
  private practiceLastRun = 0;
  private practiceLastCreateAt = 0;
  private practiceActive = true;
  private practiceTopUp: Promise<void> | null = null;
  constructor(private readonly state: DurableObjectState, private readonly env: MarketEnv) {}

  private isLobbyActive(now = Date.now()): boolean {
    return this.state.getWebSockets().length > 0 || (this.lastHumanSeenAt > 0 && now - this.lastHumanSeenAt < PRACTICE_IDLE_MS);
  }

  private async updateMoneyStatus(): Promise<void> {
    this.moneyActiveReal = await moneyActivationRecorded(this.env);
    this.moneyActive = this.moneyActiveReal || this.env.SIMULATED_WALLET_ENABLED === 'true';
  }

  private walletKind(): 'real' | 'demo' {
    return this.moneyActiveReal ? 'real' : 'demo';
  }

  async fetch(request: Request): Promise<Response> {
    try {
      this.ensureSchema();
      await this.updateMoneyStatus();
      await this.expireDueRooms();
      const url = new URL(request.url);
      const path = url.pathname;
      const requestedGame = url.searchParams.get('gameId');
      const practiceGame: PracticeGame | null = requestedGame === 'ludo' || requestedGame === 'checkers' || requestedGame === 'xo'
        ? requestedGame
        : null;
      const isHumanLobbyPath = path === '/connect' || path === '/connect-counts' || path === '/presence'
        || path === '/list' || path === '/counts' || path === '/mine'
        || path === '/create' || path.startsWith('/join/') || path.startsWith('/session/');
      if (isHumanLobbyPath) this.lastHumanSeenAt = Date.now();
      // Only top up the game whose lobby is actually open. Creating tables for every
      // game on every request burned through the free Durable Objects write budget.
      if (practiceGame && (path === '/connect' || path === '/list')) {
        this.lastPracticeGame = practiceGame;
        await this.maybeEnsurePracticeRooms(practiceGame);
      }
      if (path === '/connect' && request.method === 'GET') return this.connect(request);
      if (path === '/connect-counts' && request.method === 'GET') return this.connectCounts(request);
      if (path === '/presence' && request.method === 'POST') return this.presence(request);
      if (path === '/list' && request.method === 'GET') return reply({ rooms: this.waitingRooms(url.searchParams.get('gameId'), this.moneyActive, url.searchParams.get('practice') === '1') });
      if (path === '/counts' && request.method === 'GET') return reply({ counts: this.playerCounts() });
      if (path === '/config' && request.method === 'GET') return reply(this.marketConfig());
      if (path === '/balance' && request.method === 'GET') return this.balance(Number(url.searchParams.get('userId')));
      if (path === '/mine' && request.method === 'GET') return reply({ room: this.myRoom(Number(url.searchParams.get('userId')), url.searchParams.get('gameId')) });
      if (path === '/create' && request.method === 'POST') return this.createRoom(request);
      if (path.startsWith('/join/') && request.method === 'POST') return this.joinRoom(request, path.slice('/join/'.length));
      if (path.startsWith('/cancel/') && request.method === 'POST') return this.cancelRoom(path.slice('/cancel/'.length), Number(request.headers.get('X-Market-User')), false);
      if (path.startsWith('/session/') && request.method === 'GET') return this.session(path.slice('/session/'.length), Number(url.searchParams.get('userId')));
      if (path === '/settle' && request.method === 'POST') return this.settle(request);
      if (path === '/void' && request.method === 'POST') return this.voidMatch(request);
      if (path === '/reconcile' && request.method === 'POST') return this.reconcile();
      if (path === '/admin/rooms' && request.method === 'GET') return this.adminRooms(url.searchParams.get('gameId'));
      if (path.startsWith('/admin/room/') && request.method === 'GET') return this.adminRoom(path.slice('/admin/room/'.length));
      if (path === '/admin/settings' && request.method === 'PUT') return this.updateSettings(request);
      if (path === '/admin/practice-bots' && request.method === 'GET') return reply({ settings: await this.practiceSettings() });
      if (path === '/admin/practice-bots' && request.method === 'PUT') return this.updatePracticeSettings(request);
      if (path.startsWith('/admin/cancel/') && request.method === 'POST') return this.cancelRoom(path.slice('/admin/cancel/'.length), Number(request.headers.get('X-Market-Admin')), true);
      return reply({ error: 'Public room service route not found.' }, 404);
    } catch (error) {
      console.error('Matchmaker error:', error instanceof Error ? error.stack || error.message : String(error));
      const quotaExceeded = error instanceof Error && error.message.includes('Exceeded allowed rows written');
      return reply({
        error: quotaExceeded
          ? 'The daily game capacity has been reached. Please try again after 00:00 UTC.'
          : 'The public room service could not complete that request. Please try again.',
      }, 503);
    }
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    const input = typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (input === 'ping') { try { socket.send('pong'); } catch { socket.close(1011, 'Unable to reply'); } }
  }

  webSocketClose(): void {}
  webSocketError(): void {}

  async alarm(): Promise<void> {
    this.ensureSchema();
    await this.updateMoneyStatus();
    await this.expireDueRooms();
    if (this.lastPracticeGame) await this.ensurePracticeRooms(this.lastPracticeGame);
    await this.scheduleAlarm();
    this.broadcast();
  }

  private async expireDueRooms(): Promise<void> {
    const now = Date.now();
    const expired = this.state.storage.sql.exec<{ id: string }>(
      `SELECT id FROM public_rooms
       WHERE expires_at <= ? AND (status = 'WAITING' OR (status = 'STARTING' AND game_ready = 0))
       ORDER BY expires_at LIMIT 100`, now,
    ).toArray();
    for (const room of expired) {
      try { await this.expireRoom(room.id); }
      catch { /* Leave the room for the next alarm or fetch to retry. */ }
    }
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    const sql = this.state.storage.sql;
    const hasTables = sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='marketplace_settings'",
    ).toArray().length > 0;
    if (hasTables) {
      const roomCols = sql.exec<{ name: string }>('PRAGMA table_info(public_rooms)').toArray();
      const playerCols = sql.exec<{ name: string }>('PRAGMA table_info(public_room_players)').toArray();
      const hasSettingsRow = sql.exec<{ settings_json: string }>('SELECT settings_json FROM marketplace_settings WHERE singleton = 1').toArray().length > 0;
      if (roomCols.some((c) => c.name === 'bot_id') && playerCols.some((c) => c.name === 'disconnected_at') && hasSettingsRow) {
        this.schemaReady = true;
        return;
      }
    }
    sql.exec(`CREATE TABLE IF NOT EXISTS public_rooms (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, game_id TEXT NOT NULL, creator_id INTEGER NOT NULL,
      creator_name TEXT NOT NULL, status TEXT NOT NULL, capacity INTEGER NOT NULL, player_count INTEGER NOT NULL,
      entry_credits INTEGER NOT NULL, options_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      commission_bps INTEGER NOT NULL, match_id TEXT, game_ready INTEGER NOT NULL DEFAULT 1, pool_tenths INTEGER NOT NULL DEFAULT 0,
      fee_tenths INTEGER NOT NULL DEFAULT 0, payout_tenths INTEGER NOT NULL DEFAULT 0, winner INTEGER,
      settled_at INTEGER, wallet_kind TEXT NOT NULL DEFAULT 'demo' CHECK (wallet_kind IN ('demo','real','free')))`);
    const roomColumns = sql.exec<{ name: string }>('PRAGMA table_info(public_rooms)').toArray();
    if (!roomColumns.some((column) => column.name === 'game_ready')) {
      sql.exec('ALTER TABLE public_rooms ADD COLUMN game_ready INTEGER NOT NULL DEFAULT 1');
    }
    if (!roomColumns.some((column) => column.name === 'wallet_kind')) {
      sql.exec("ALTER TABLE public_rooms ADD COLUMN wallet_kind TEXT NOT NULL DEFAULT 'demo' CHECK (wallet_kind IN ('demo','real','free'))");
      roomColumns.push({ name: 'wallet_kind' });
    }
    if (!roomColumns.some((column) => column.name === 'is_practice')) {
      sql.exec('ALTER TABLE public_rooms ADD COLUMN is_practice INTEGER NOT NULL DEFAULT 0');
      roomColumns.push({ name: 'is_practice' });
    }
    if (!roomColumns.some((column) => column.name === 'bot_id')) {
      sql.exec('ALTER TABLE public_rooms ADD COLUMN bot_id INTEGER');
      roomColumns.push({ name: 'bot_id' });
    }
    sql.exec(`CREATE INDEX IF NOT EXISTS public_rooms_status_time ON public_rooms(status, created_at DESC)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS public_rooms_practice ON public_rooms(is_practice, status, created_at DESC)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS public_room_players (
      room_id TEXT NOT NULL, user_id INTEGER NOT NULL, display_name TEXT NOT NULL, seat INTEGER NOT NULL,
      reserved_units INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL,
      PRIMARY KEY(room_id, user_id), UNIQUE(room_id, seat))`);
    const playerColumns = sql.exec<{ name: string }>('PRAGMA table_info(public_room_players)').toArray();
    if (!playerColumns.some((column) => column.name === 'disconnected_at')) {
      sql.exec('ALTER TABLE public_room_players ADD COLUMN disconnected_at INTEGER');
    }
    sql.exec(`CREATE INDEX IF NOT EXISTS public_room_players_user ON public_room_players(user_id, joined_at DESC)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS public_room_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL, actor_user_id INTEGER,
      event_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    sql.exec(`CREATE INDEX IF NOT EXISTS public_room_events_room ON public_room_events(room_id, id)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS public_room_idempotency (user_id INTEGER NOT NULL, request_key TEXT NOT NULL, room_id TEXT NOT NULL, PRIMARY KEY(user_id, request_key))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS marketplace_settings (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), settings_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS marketplace_admin_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, admin_user_id INTEGER NOT NULL, action TEXT NOT NULL,
      entity_id TEXT, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    sql.exec('INSERT OR IGNORE INTO marketplace_settings (singleton, settings_json, updated_at) VALUES (1, ?, ?)', JSON.stringify(DEFAULT_MARKETPLACE_SETTINGS), Date.now());
    const storedSettings = sql.exec<{ settings_json: string }>('SELECT settings_json FROM marketplace_settings WHERE singleton = 1').toArray()[0]?.settings_json;
    if (storedSettings && (storedSettings.includes('[10,') || storedSettings.includes(',20,') || !storedSettings.includes('10000') || !storedSettings.includes(`"waitingSeconds":${MATCHMAKING_WAITING_SECONDS}`))) {
      sql.exec('UPDATE marketplace_settings SET settings_json = ?, updated_at = ? WHERE singleton = 1', JSON.stringify(DEFAULT_MARKETPLACE_SETTINGS), Date.now());
    }
    this.schemaReady = true;
  }

  private settings(): MarketplaceSettings {
    const raw = this.state.storage.sql.exec<{ settings_json: string }>('SELECT settings_json FROM marketplace_settings WHERE singleton = 1').toArray()[0]?.settings_json;
    try {
      return validateMarketplaceSettings(JSON.parse(raw || '')) || DEFAULT_MARKETPLACE_SETTINGS;
    }
    catch { return DEFAULT_MARKETPLACE_SETTINGS; }
  }

  private marketConfig(): MarketplaceSettings {
    const settings = this.settings();
    return { ...settings, standardAmounts: this.moneyActive ? settings.standardAmounts : [], customEnabled: this.moneyActive && settings.customEnabled, realMoneyEnabled: this.moneyActiveReal };
  }

  private async practiceSettings(): Promise<PracticeBotSettings> {
    try {
      const row = await this.env.DB.prepare('SELECT settings_json FROM practice_bot_settings WHERE singleton = 1').first<{ settings_json: string }>();
      const settings = parsePracticeBotSettings(JSON.parse(row?.settings_json || '')) || DEFAULT_PRACTICE_BOT_SETTINGS;
      this.practiceActive = settings.enabled;
      return settings;
    } catch {
      this.practiceActive = DEFAULT_PRACTICE_BOT_SETTINGS.enabled;
      return DEFAULT_PRACTICE_BOT_SETTINGS;
    }
  }

  private async updatePracticeSettings(request: Request): Promise<Response> {
    const adminId = Number(request.headers.get('X-Market-Admin'));
    if (!Number.isSafeInteger(adminId) || adminId <= 0) return reply({ error: 'Administrator identity is missing.' }, 401);
    const input = await request.json().catch(() => null);
    const settings = parsePracticeBotSettings(input);
    if (!settings) return reply({ error: 'Practice opponent settings are invalid.' }, 400);
    await this.env.DB.prepare('UPDATE practice_bot_settings SET settings_json = ?, updated_at = CURRENT_TIMESTAMP WHERE singleton = 1').bind(JSON.stringify(settings)).run();
    this.adminAudit(adminId, 'PRACTICE_BOTS_SETTINGS_CHANGED', null, settings);
    await this.ensurePracticeRooms(this.lastPracticeGame ?? undefined);
    await this.scheduleAlarm();
    this.broadcast();
    return reply({ settings });
  }

  private async maybeEnsurePracticeRooms(game: PracticeGame): Promise<void> {
    const now = Date.now();
    if (now - this.practiceLastRun < 15_000) return;
    this.practiceLastRun = now;
    await this.ensurePracticeRooms(game).catch(() => undefined);
  }

  /** Serialize the alarm and request-time top-ups so a slot cannot be filled twice. */
  private async ensurePracticeRooms(game?: PracticeGame): Promise<void> {
    if (this.practiceTopUp) return this.practiceTopUp;
    this.practiceTopUp = this.runPracticeTopUp(game).finally(() => { this.practiceTopUp = null; });
    return this.practiceTopUp;
  }

  private practiceTablesCreatedSince(since: number): number {
    const row = this.state.storage.sql.exec<{ total: number }>(
      'SELECT COUNT(*) AS total FROM public_rooms WHERE is_practice = 1 AND created_at >= ?',
      since,
    ).toArray()[0];
    return typeof row?.total === 'number' ? row.total : 0;
  }

  /**
   * Refresh a table that is about to run out instead of deleting it and building a new
   * one. One row written here replaces roughly fifteen on the create/expire path, which
   * is what lets the lobby keep a 90-second countdown on the free plan.
   */
  private async recyclePracticeRooms(game: PracticeGame, settings: PracticeBotSettings, now: number): Promise<void> {
    const waitMs = settings.waitingSeconds * 1000;
    const due = this.state.storage.sql.exec<{ id: string; code: string }>(
      `SELECT id, code FROM public_rooms
       WHERE is_practice = 1 AND game_id = ? AND status = 'WAITING' AND game_ready = 1 AND player_count = 1
         AND expires_at > ?
         AND (expires_at <= ? OR expires_at > ?)
       ORDER BY expires_at LIMIT 8`,
      game, now, now + PRACTICE_RECYCLE_WINDOW_MS, now + waitMs,
    ).toArray();
    if (!due.length) return;
    await Promise.all(due.map((room, index) => {
      const expiresAt = now + waitMs + index * 2_000;
      this.state.storage.sql.exec("UPDATE public_rooms SET expires_at = ? WHERE id = ? AND status = 'WAITING'", expiresAt, room.id);
      return this.extendGameRoom(room.code, expiresAt, settings.turnDelayMinMs, settings.turnDelayMaxMs);
    }));
    this.broadcast();
  }

  private async runPracticeTopUp(game?: PracticeGame): Promise<void> {
    const settings = await this.practiceSettings();
    const now = Date.now();
    if (!settings.enabled || !this.isLobbyActive(now) || !game || !settings.games.includes(game)) return;
    await this.recyclePracticeRooms(game, settings, now);
    // Expired practice rooms are kept, so this counts today's table creations without
    // spending any write budget of its own.
    const allowance = practiceBudgetRemaining(this.practiceTablesCreatedSince(Math.floor(now / 86_400_000) * 86_400_000));
    if (allowance === 0) return;
    const existing = this.state.storage.sql.exec<{ game_id: string; entry_credits: number; bot_id: number | null }>(
      "SELECT game_id, entry_credits, bot_id FROM public_rooms WHERE is_practice = 1 AND status = 'WAITING' AND expires_at > ? AND game_id = ?",
      now, game,
    ).toArray();
    const coldStart = existing.length === 0;
    if (!coldStart && now - this.practiceLastCreateAt < 20_000) return;
    const pulse = Math.floor(now / 15_000);

    if (game === 'ludo') {
      const busyRows = this.state.storage.sql.exec<{ bot_id: number }>(
        `SELECT DISTINCT bot_id FROM public_rooms
         WHERE game_id = 'ludo' AND is_practice = 1 AND bot_id IS NOT NULL
           AND (status IN ('FULL', 'STARTING', 'IN_PROGRESS', 'SETTLING') OR (status = 'WAITING' AND expires_at > ?))`,
        now,
      ).toArray();
      const busyBotIds = new Set(busyRows.map((row) => row.bot_id));
      const existingWaitingAmounts = existing.map((room) => room.entry_credits);
      const market = this.settings();
      const planned = planOrganicLudoTables({
        eligibleBotIds: settings.botIds,
        busyBotIds,
        existingWaitingAmounts,
        configuredAmounts: settings.amounts,
        standardAmounts: market.standardAmounts,
        customEnabled: market.customEnabled,
        waitingSeconds: settings.waitingSeconds,
      });
      if (!planned.length) return;
      this.practiceLastCreateAt = now;
      // A cold lobby can fill several tables at once. Afterwards add at most one
      // table per check so a busy lobby cannot exhaust the Durable Objects write quota.
      const batch = Math.min(allowance, coldStart ? planned.length : 1);
      for (const plan of planned.slice(0, batch)) {
        const house = ludoHousePlayer(plan.botId);
        const bot = await this.env.DB.prepare('SELECT first_name FROM users WHERE id = ? AND is_bot = 1').bind(plan.botId).first<{ first_name: string }>();
        if (!bot) continue;
        const displayName = house ? house.name : bot.first_name;
        const idempotencyKey = `practice-${plan.botId}-ludo-${plan.amount}-${pulse}`;
        if (idempotencyKey.length > 80) continue;
        const body = JSON.stringify({
          gameId: 'ludo',
          userId: plan.botId,
          displayName,
          entry: { kind: plan.entryKind, amount: plan.amount },
          options: { player0Color: plan.player0Color, crownTarget: plan.crownTarget },
          idempotencyKey,
        });
        await this.createRoom(new Request('https://market/create-practice', { method: 'POST', headers: { 'content-type': 'application/json' }, body }), {
          botId: plan.botId, botName: displayName, settings, waitSeconds: plan.waitSeconds, tier: plan.tier,
        });
      }
      return;
    }

    const counts = new Map<number, number>();
    for (const room of existing) counts.set(room.entry_credits, (counts.get(room.entry_credits) || 0) + 1);
    const amount = settings.amounts.find((value) => (counts.get(value) || 0) < settings.maxRoomsPerGame);
    if (amount === undefined) return;
    const noPhotoPool = settings.botIds.filter((id) => !ludoHousePlayer(id)?.avatar);
    const pool = noPhotoPool.length ? noPhotoPool : settings.botIds;
    const botId = pool[Math.floor(now / 60_000) % pool.length];
    const bot = await this.env.DB.prepare('SELECT first_name FROM users WHERE id = ? AND is_bot = 1').bind(botId).first<{ first_name: string }>();
    if (!bot) return;
    this.practiceLastCreateAt = now;
    const idempotencyKey = `practice-${botId}-${game}-${amount}-${pulse}`;
    if (idempotencyKey.length > 80) return;
    const body = JSON.stringify({
      gameId: game,
      userId: botId,
      displayName: bot.first_name,
      entry: { kind: 'standard', amount },
      options: {},
      idempotencyKey,
    });
    await this.createRoom(new Request('https://market/create-practice', { method: 'POST', headers: { 'content-type': 'application/json' }, body }), {
      botId, botName: bot.first_name, settings,
    });
  }

  private async balance(userId: number): Promise<Response> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return reply({ error: 'Player account is unavailable.' }, 400);
    if (!this.moneyActive) return reply({ error: 'Wallet services are unavailable until required approvals are recorded.' }, 403);
    if (this.moneyActiveReal) {
      const eligibility = await moneyEligibilityError(this.env, userId);
      if (eligibility) return reply({ error: eligibility }, 403);
    }
    const kind = this.walletKind();
    const wallet = await this.env.DB.prepare("SELECT balance_santim FROM wallets WHERE user_id = ? AND wallet_kind = ?").bind(userId, kind).first<{ balance_santim: number }>();
    return reply({ balanceSantim: wallet?.balance_santim || 0, balance: (wallet?.balance_santim || 0) / 100 });
  }

  private async reserveWallet(userId: number, amountSantim: number, key: string, reference: string, walletKind: 'real' | 'demo' = this.walletKind()): Promise<boolean> {
    const previous = await this.env.DB.prepare(`SELECT t.amount_santim, w.user_id FROM wallet_transactions t
      JOIN wallets w ON w.id = t.wallet_id WHERE t.idempotency_key = ? AND t.wallet_kind = ?`).bind(key, walletKind).first<{ amount_santim: number; user_id: number }>();
    if (previous) return previous.user_id === userId && previous.amount_santim === -amountSantim;
    try {
      const result = await this.env.DB.prepare(`INSERT INTO wallet_transactions
        (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim, idempotency_key, actor_type, actor_id, reference)
        SELECT ?, id, ?, 'match_entry', -?, balance_santim - ?, ?, 'user', ?, ?
        FROM wallets WHERE user_id = ? AND wallet_kind = ? AND balance_santim >= ?`)
        .bind(crypto.randomUUID(), walletKind, amountSantim, amountSantim, key, String(userId), reference, userId, walletKind, amountSantim).run();
      if (result.meta.changes === 1) return true;
    } catch { /* A concurrent request may have reserved these funds first. */ }
    const repeated = await this.env.DB.prepare(`SELECT t.amount_santim, w.user_id FROM wallet_transactions t
      JOIN wallets w ON w.id = t.wallet_id WHERE t.idempotency_key = ? AND t.wallet_kind = ?`).bind(key, walletKind).first<{ amount_santim: number; user_id: number }>();
    return Boolean(repeated && repeated.user_id === userId && repeated.amount_santim === -amountSantim);
  }

  private async creditWallet(userId: number, amountSantim: number, category: 'match_payout' | 'refund', key: string, reference: string, walletKind: 'real' | 'demo' = this.walletKind()): Promise<boolean> {
    const previous = await this.env.DB.prepare(`SELECT t.amount_santim, w.user_id FROM wallet_transactions t
      JOIN wallets w ON w.id = t.wallet_id WHERE t.idempotency_key = ? AND t.wallet_kind = ?`).bind(key, walletKind).first<{ amount_santim: number; user_id: number }>();
    if (previous) return previous.user_id === userId && previous.amount_santim === amountSantim;
    try {
      const result = await this.env.DB.prepare(`INSERT INTO wallet_transactions
        (id, wallet_id, wallet_kind, category, amount_santim, balance_after_santim, idempotency_key, actor_type, actor_id, reference)
        SELECT ?, id, ?, ?, ?, balance_santim + ?, ?, 'system', NULL, ?
        FROM wallets WHERE user_id = ? AND wallet_kind = ?`)
        .bind(crypto.randomUUID(), walletKind, category, amountSantim, amountSantim, key, reference, userId, walletKind).run();
      if (result.meta.changes === 1) return true;
    } catch { /* The idempotency key can be written by a concurrent settlement. */ }
    const repeated = await this.env.DB.prepare(`SELECT t.amount_santim, w.user_id FROM wallet_transactions t
      JOIN wallets w ON w.id = t.wallet_id WHERE t.idempotency_key = ? AND t.wallet_kind = ?`).bind(key, walletKind).first<{ amount_santim: number; user_id: number }>();
    return Boolean(repeated && repeated.user_id === userId && repeated.amount_santim === amountSantim);
  }

  private async refundWallet(userId: number, amountSantim: number, holdKey: string, reference: string, walletKind: 'real' | 'demo' = this.walletKind()): Promise<boolean> {
    const hold = await this.env.DB.prepare(`SELECT t.amount_santim, w.user_id FROM wallet_transactions t
      JOIN wallets w ON w.id = t.wallet_id WHERE t.idempotency_key = ? AND t.wallet_kind = ?`).bind(holdKey, walletKind).first<{ amount_santim: number; user_id: number }>();
    if (!hold) return true;
    if (hold.user_id !== userId || hold.amount_santim !== -amountSantim) return false;
    return this.creditWallet(userId, amountSantim, 'refund', `room-refund:${holdKey}`, reference, walletKind);
  }

  private async createRoom(request: Request, practice?: { botId: number; botName: string; settings: PracticeBotSettings; waitSeconds?: number; tier?: LudoTier }): Promise<Response> {
    const raw = await request.json().catch(() => null);
    const input = raw as {
      gameId?: unknown; userId?: unknown; displayName?: unknown; entry?: unknown;
      options?: unknown; idempotencyKey?: unknown;
    } | null;
    if (!input) return reply({ error: 'Room details are invalid.' }, 400);
    if (!isMarketplaceGame(input.gameId) || input.gameId === 'poker' || !Number.isSafeInteger(input.userId) || (input.userId as number) <= 0 || typeof input.displayName !== 'string') return reply({ error: 'Room details are invalid.' }, 400);
    if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{12,80}$/.test(input.idempotencyKey)) return reply({ error: 'Room request key is invalid.' }, 400);
    const options = safeOptions(input.gameId, input.options);
    if (!options) return reply({ error: 'Those game settings are not supported.' }, 400);
    // The practice tier is assigned by the server from the bot identity, never by the
    // client, and is stored with the room so the lobby can label the table.
    if (practice?.tier && input.gameId === 'ludo') options.practiceTier = practice.tier;
    const settings = this.settings();
    const entryAmount = practice ? (input.entry as { kind?: unknown; amount?: unknown })?.amount : parseEntryChoice(input.entry, settings);
    if (!Number.isSafeInteger(entryAmount) || (entryAmount as number) < 0) return reply({ error: 'Choose free play or an available ETB entry amount.' }, 400);
    const amount = entryAmount as number;
    const userId = input.userId as number;
    if (amount > 0 && !practice) {
      if (!this.moneyActive) return reply({ error: 'Paid rooms are unavailable until required approvals are recorded.' }, 403);
      if (this.moneyActiveReal) {
        const eligibility = await moneyEligibilityError(this.env, userId);
        if (eligibility) return reply({ error: eligibility }, 403);
      }
    }
    const displayName = (practice ? practice.botName : input.displayName).slice(0, 32);
    const createdAt = Date.now();
    const practiceWaitMs = practice ? (practice.waitSeconds ?? practice.settings.waitingSeconds) * 1000 : MATCHMAKING_WAITING_SECONDS * 1000;
    const expiresAt = createdAt + practiceWaitMs;
    const transaction = this.state.storage.transactionSync(() => {
      const existing = this.state.storage.sql.exec<{ room_id: string }>('SELECT room_id FROM public_room_idempotency WHERE user_id = ? AND request_key = ?', userId, input.idempotencyKey).toArray()[0];
      if (existing) {
        const existingRoom = this.roomRow(existing.room_id);
        if (existingRoom && !isCancelledOrExpiredRoom(existingRoom.status)) {
          return { roomId: existing.room_id, created: false };
        }
        this.state.storage.sql.exec('DELETE FROM public_room_idempotency WHERE user_id = ? AND request_key = ?', userId, input.idempotencyKey);
      }
      let code = roomCode();
      for (let attempt = 0; attempt < 8 && this.roomRow(code); attempt++) code = roomCode();
      const staked = amount > 0 && this.moneyActive && (!practice || input.gameId === 'ludo');
      const walletKind = staked ? this.walletKind() : 'free';
      const reservedSantim = staked ? amount * 100 : 0;
      this.state.storage.sql.exec(`INSERT INTO public_rooms (id, code, game_id, creator_id, creator_name, status, capacity, player_count,
        entry_credits, options_json, created_at, expires_at, commission_bps, match_id, game_ready, wallet_kind, is_practice, bot_id)
        VALUES (?, ?, ?, ?, ?, 'STARTING', 2, 1, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?)`,
        code, code, input.gameId, userId, displayName, amount, JSON.stringify(options), createdAt, expiresAt, walletKind, practice ? 1 : 0, practice ? practice.botId : null);
      this.state.storage.sql.exec('INSERT INTO public_room_players (room_id, user_id, display_name, seat, reserved_units, joined_at) VALUES (?, ?, ?, 0, ?, ?)', code, userId, displayName, reservedSantim, createdAt);
      this.state.storage.sql.exec('INSERT INTO public_room_idempotency (user_id, request_key, room_id) VALUES (?, ?, ?)', userId, input.idempotencyKey, code);
      this.recordEvent(code, userId, 'ROOM_CREATED', { gameId: input.gameId, entryAmount: amount, options, practice: Boolean(practice) });
      return { roomId: code, created: true };
    });
    const room = this.roomRow(transaction.roomId);
    if (!room) return reply({ error: 'Room request could not be found.' }, 503);
    if (isCancelledOrExpiredRoom(room.status)) {
      this.state.storage.sql.exec('DELETE FROM public_room_idempotency WHERE user_id = ? AND request_key = ?', userId, input.idempotencyKey);
      return reply({ error: 'That room request could not be completed. Start a new request.' }, 409);
    }
    if (!transaction.created && room.game_ready !== 1) return reply({ error: 'Room setup is still in progress. Refresh in a moment.' }, 409);
    if (transaction.created && amount > 0 && isFundedWalletKind(room.wallet_kind)) {
      const holdKey = `public-room-entry:${room.code}:0`;
      const roomWalletKind = room.wallet_kind;
      if (!(await this.reserveWallet(userId, amount * 100, holdKey, room.code, roomWalletKind))) {
        await this.cancelBySystem(room.id, 'INSUFFICIENT_WALLET_BALANCE', false);
        return reply({ error: 'Your available wallet balance is too low for this room.' }, 402);
      }
    }
    if (transaction.created) {
      try {
        await this.env.DB.prepare(`INSERT INTO game_rooms (id, code, game_id, host_user_id, status, capacity, mode, expires_at, is_public, entry_amount_santim, wallet_kind)
          VALUES (?, ?, ?, ?, 'waiting', 2, 'free', ?, 1, ?, ?)`)
          .bind(room.code, room.code, room.game_id, userId, new Date(room.expires_at).toISOString(), amount * 100, gameRoomWalletKind(room.wallet_kind)).run();
      } catch {
        await this.cancelBySystem(room.id, 'GAME_ROOM_RECORD_FAILED', false);
        return reply({ error: 'Could not save the game room. Any held wallet funds were returned.' }, 503);
      }
      const stub = this.env.GAME_ROOM.get(this.env.GAME_ROOM.idFromName(room.code));
      const initialized = await stub.fetch('https://room/create', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: room.code, gameId: room.game_id, userId, displayName, expiresAt,
          publicRoomId: room.id, publicRoomOptions: options, entryCredits: amount,
          ...(practice ? { isPractice: true, botId: practice.botId, botProfile: { id: practice.botId, name: displayName, skill: practice.settings.skill, delayMinMs: practice.settings.turnDelayMinMs, delayMaxMs: practice.settings.turnDelayMaxMs, ...(practice.tier ? { tier: practice.tier } : {}) } } : {}) }),
      });
      if (!initialized.ok) {
        await this.cancelBySystem(room.id, 'ROOM_SETUP_FAILED');
        return reply({ error: 'Could not start the room. Any held wallet funds were returned.' }, 503);
      }
      this.state.storage.sql.exec('UPDATE public_rooms SET game_ready = 1, status = \'WAITING\' WHERE id = ? AND status = \'STARTING\'', room.id);
      this.recordEvent(room.id, null, 'GAME_ROOM_READY', {});
    }
    await this.scheduleAlarm();
    this.broadcast();
    const wallet = this.moneyActive && !practice ? await this.env.DB.prepare("SELECT balance_santim FROM wallets WHERE user_id = ? AND wallet_kind = ?").bind(userId, this.walletKind()).first<{ balance_santim: number }>() : null;
    return reply({ room: this.roomViewForUser(room.id, userId), balanceSantim: wallet?.balance_santim || 0, balance: (wallet?.balance_santim || 0) / 100 }, transaction.created ? 201 : 200);
  }

  private async joinRoom(request: Request, id: string): Promise<Response> {
    const code = id.toUpperCase();
    const input = await request.json().catch(() => null) as { userId?: unknown; displayName?: unknown } | null;
    if (!/^[23456789A-HJ-NP-Z]{6}$/.test(code) || !input || !Number.isSafeInteger(input.userId) || (input.userId as number) <= 0 || typeof input.displayName !== 'string') return reply({ error: 'Room or player details are invalid.' }, 400);
    const room = this.roomRow(code);
    if (!room) return reply({ error: 'Public room not found.' }, 404);
    if (room.game_id === 'poker') return reply({ error: 'American Texas is coming soon.' }, 409);
    if (room.is_practice && !(await this.practiceSettings()).enabled) return reply({ error: 'Practice tables are temporarily unavailable.' }, 403);
    if (this.isPlayer(code, input.userId as number)) return reply({ error: 'You already joined this room.' }, 409);
    if (room.status !== 'WAITING' || room.game_ready !== 1 || room.expires_at <= Date.now()) {
      if (room.status === 'WAITING' && room.expires_at <= Date.now()) await this.expireRoom(code);
      return reply({ error: room.status === 'WAITING' ? 'This room has expired.' : 'This room is no longer available.' }, 409);
    }
    const userId = input.userId as number;
    if (isFundedWalletKind(room.wallet_kind)) {
      if (!this.moneyActive) return reply({ error: 'Paid rooms are unavailable until required approvals are recorded.' }, 403);
      if (this.moneyActiveReal) {
        const eligibility = await moneyEligibilityError(this.env, userId);
        if (eligibility) return reply({ error: eligibility }, 403);
      }
    }
    const displayName = input.displayName.slice(0, 32);
    const joinedAt = Date.now();
    const result = this.state.storage.transactionSync(() => {
      const current = this.roomRow(code);
      if (!current || current.status !== 'WAITING' || current.game_ready !== 1 || current.expires_at <= joinedAt || current.player_count >= current.capacity) return { ok: false as const, error: 'This room is full or no longer available.' };
      const seat = current.player_count;
      const reservedUnits = isFundedWalletKind(current.wallet_kind) ? current.entry_credits * 100 : 0;
      this.state.storage.sql.exec('INSERT INTO public_room_players (room_id, user_id, display_name, seat, reserved_units, joined_at) VALUES (?, ?, ?, ?, ?, ?)', code, userId, displayName, seat, reservedUnits, joinedAt);
      const playerCount = seat + 1;
      this.state.storage.sql.exec('UPDATE public_rooms SET player_count = ?, status = \'STARTING\' WHERE id = ? AND status = \'WAITING\'', playerCount, code);
      this.recordEvent(code, userId, 'PLAYER_JOIN_RESERVED', { seat, playerCount, capacity: current.capacity });
      return { ok: true as const, full: playerCount >= current.capacity, seat, amountSantim: reservedUnits };
    });
    if (!result.ok) return reply({ error: result.error }, 409);
    if (isFundedWalletKind(room.wallet_kind)) {
      if (!(await this.reserveWallet(userId, result.amountSantim, `public-room-entry:${code}:${result.seat}`, code, room.wallet_kind))) {
        this.state.storage.transactionSync(() => {
          this.state.storage.sql.exec('DELETE FROM public_room_players WHERE room_id = ? AND user_id = ? AND seat = ?', code, userId, result.seat);
          this.state.storage.sql.exec("UPDATE public_rooms SET player_count = player_count - 1, status = 'WAITING' WHERE id = ? AND status = 'STARTING'", code);
          this.recordEvent(code, userId, 'PLAYER_JOIN_REJECTED_INSUFFICIENT_FUNDS', { seat: result.seat });
        });
        this.broadcast();
        return reply({ error: 'Your available wallet balance is too low for this room.' }, 402);
      }
      const afterReserve = this.roomRow(code);
      if (!afterReserve || afterReserve.status !== 'STARTING') {
        await this.refundWallet(userId, result.amountSantim, `public-room-entry:${code}:${result.seat}`, code, room.wallet_kind);
        this.state.storage.sql.exec('UPDATE public_room_players SET reserved_units = 0 WHERE room_id = ? AND user_id = ? AND seat = ?', code, userId, result.seat);
        this.broadcast();
        return reply({ error: 'This room was closed before the match started.' }, 409);
      }
    }
    this.broadcast();
    if (result.full) {
      this.recordEvent(code, userId, 'GAME_STARTING', {});
      const stub = this.env.GAME_ROOM.get(this.env.GAME_ROOM.idFromName(code));
      const joined = await stub.fetch('https://room/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, userId, displayName }) });
      if (!joined.ok) {
        await this.cancelBySystem(code, 'GAME_START_FAILED');
        return reply({ error: 'The game could not start. Reserved funds are being returned.' }, 503);
      }
      const row = this.roomRow(code);
      const matchId = row ? `${row.game_id}-${row.code}` : null;
      const started = this.state.storage.transactionSync(() => {
        const current = this.roomRow(code);
        if (!current || current.status !== 'STARTING') return false;
        this.state.storage.sql.exec("UPDATE public_rooms SET status = 'IN_PROGRESS', match_id = ? WHERE id = ?", matchId, code);
        this.recordEvent(code, userId, 'GAME_STARTED', { matchId });
        return true;
      });
      if (!started) {
        await this.cancelGameRoom(code);
        return reply({ error: 'The room closed while the game was starting.' }, 409);
      }
      this.broadcast();
    } else {
      this.state.storage.transactionSync(() => {
        this.state.storage.sql.exec("UPDATE public_rooms SET status = 'WAITING' WHERE id = ? AND status = 'STARTING'", code);
        this.recordEvent(code, userId, 'PLAYER_JOINED', { seat: result.seat, playerCount: result.seat + 1, capacity: room.capacity });
      });
    }
    const balance = this.moneyActive ? await this.env.DB.prepare("SELECT balance_santim FROM wallets WHERE user_id = ? AND wallet_kind = ?").bind(userId, this.walletKind()).first<{ balance_santim: number }>() : null;
    return reply({ room: this.roomViewForUser(code, userId), balanceSantim: balance?.balance_santim || 0, balance: (balance?.balance_santim || 0) / 100 }, 201);
  }

  private async cancelRoom(id: string, userId: number, administrator: boolean): Promise<Response> {
    const row = this.roomRow(id.toUpperCase());
    if (!row) return reply({ error: 'Public room not found.' }, 404);
    if (administrator) {
      if (!Number.isSafeInteger(userId) || userId <= 0) return reply({ error: 'Administrator identity is missing.' }, 401);
      if (row.status === 'COMPLETED' || row.status === 'CANCELLED' || row.status === 'EXPIRED') return reply({ error: 'This room is already closed.' }, 409);
      if (row.status === 'STARTING' || row.status === 'SETTLING') return reply({ error: 'This room is starting or settling and cannot be cancelled right now.' }, 409);
    } else {
      if (!Number.isSafeInteger(userId) || userId <= 0) return reply({ error: 'Sign in to cancel your room.' }, 401);
      if (row.creator_id !== userId) return reply({ error: 'Only the room creator can cancel this room.' }, 403);
      if (row.status === 'CANCELLED' || row.status === 'EXPIRED') return reply({ room: this.roomView(row.id) });
      if (!isCreatorCancellableRoom(row.status) || row.match_id) return reply({ error: 'This room can no longer be cancelled by its creator.' }, 409);
    }
    if (row.match_id) {
      const active = await this.env.DB.prepare("SELECT id FROM matches WHERE id = ? AND status = 'active'").bind(row.match_id).first();
      if (active) return reply({ error: 'The match has started and can no longer be cancelled.' }, 409);
    }
    if (administrator && row.match_id) {
      const completed = await this.env.DB.prepare("SELECT id FROM matches WHERE id = ? AND status = 'completed'").bind(row.match_id).first();
      if (completed) return reply({ error: 'The verified match is complete and cannot be cancelled.' }, 409);
    }
    const cancelled = this.state.storage.transactionSync(() => {
      const current = this.roomRow(row.id);
      if (!current || ['COMPLETED', 'CANCELLED', 'EXPIRED', 'SETTLING'].includes(current.status)) return false;
      if (administrator) {
        if (current.status === 'STARTING') return false;
      } else if (!isCreatorCancellableRoom(current.status) || current.match_id) return false;
      this.state.storage.sql.exec("UPDATE public_rooms SET status = 'CANCELLED' WHERE id = ?", current.id);
      this.recordEvent(current.id, userId, administrator ? 'ADMIN_CANCELLED' : 'CREATOR_CANCELLED', { previousStatus: current.status });
      return true;
    });
    if (!cancelled) return reply({ error: 'This room is no longer available to cancel.' }, 409);
    const refunded = await this.refundRoom(row.id);
    await this.cancelGameRoom(row.code);
    if (administrator) this.adminAudit(userId, 'ROOM_CANCELLED', row.id, { previousStatus: row.status });
    this.broadcast();
    if (!refunded) return reply({ error: 'The room was closed, but a refund is pending reconciliation.' }, 503);
    return reply({ room: this.roomView(row.id) });
  }

  private session(id: string, userId: number): Response {
    const code = id.toUpperCase();
    const row = this.roomRow(code);
    if (!row || !this.isPlayer(code, userId)) return reply({ error: 'You are not a player in this room.' }, 403);
    if (row.game_id === 'poker') return reply({ error: 'American Texas is coming soon.' }, 409);
    if (row.status !== 'IN_PROGRESS' && row.status !== 'SETTLING' && row.status !== 'COMPLETED') return reply({ error: 'This room is still preparing the game.' }, 409);
    return reply({ code: row.code, gameId: row.game_id, matchId: row.match_id, room: this.roomViewForUser(row.id, userId) });
  }

  private async settle(request: Request): Promise<Response> {
    const input = await request.json().catch(() => null) as { code?: unknown; matchId?: unknown } | null;
    if (!input || typeof input.code !== 'string' || typeof input.matchId !== 'string') return reply({ error: 'Settlement reference is invalid.' }, 400);
    const row = this.roomRow(input.code.toUpperCase());
    if (!row || row.match_id !== input.matchId || !['IN_PROGRESS', 'SETTLING', 'COMPLETED'].includes(row.status)) return reply({ error: 'Match is not ready for settlement.' }, 409);
    const record = await this.env.DB.prepare('SELECT room_id, status, result_json FROM matches WHERE id = ?').bind(input.matchId).first<{ room_id: string; status: string; result_json: string | null }>();
    if (record?.room_id === row.id && record.status === 'voided') return this.refundVoidedMatch(row.id, input.matchId);
    if (!record || record.room_id !== row.id || record.status !== 'completed' || !record.result_json) return reply({ error: 'The match result has not been verified by the game service.' }, 409);
    let winner: number | 'draw';
    try {
      const result = JSON.parse(record.result_json) as { winner?: unknown };
      if (result.winner === 'draw') winner = 'draw';
      else if (Number.isInteger(result.winner) && (result.winner as number) >= 0 && (result.winner as number) < row.capacity) winner = result.winner as number;
      else return reply({ error: 'The match result is invalid.' }, 409);
    } catch { return reply({ error: 'The match result is invalid.' }, 409); }
    const players = this.state.storage.sql.exec<PlayerRow>('SELECT user_id, display_name, seat, reserved_units FROM public_room_players WHERE room_id = ? ORDER BY seat', row.id).toArray();
    if (players.length !== row.capacity) return reply({ error: 'The completed match has an incomplete room.' }, 409);
    const calculated = isFundedWalletKind(row.wallet_kind) ? calculateSettlement(row.entry_credits, players.length) : { poolTenths: 0, payoutTenths: 0, perWinnerTenths: 0 };
    const locked = this.state.storage.transactionSync(() => {
      const current = this.roomRow(row.id);
      if (!current || current.status === 'CANCELLED' || current.status === 'EXPIRED') return 'closed';
      if (current.status === 'COMPLETED') return 'already';
      if (current.status === 'IN_PROGRESS') {
        this.state.storage.sql.exec("UPDATE public_rooms SET status = 'SETTLING' WHERE id = ? AND status = 'IN_PROGRESS'", row.id);
        this.recordEvent(row.id, null, 'SETTLEMENT_STARTED', { matchId: input.matchId });
      }
      return 'settling';
    });
    if (locked === 'closed') return reply({ error: 'Room was closed before settlement.' }, 409);
    if (locked === 'already') {
      return reply({ settled: false, alreadySettled: true, room: this.roomView(row.id) });
    }

    const walletKind = isFundedWalletKind(row.wallet_kind) ? row.wallet_kind : null;
    if (walletKind) {
      for (const player of players) {
        const hold = await this.env.DB.prepare(`SELECT amount_santim FROM wallet_transactions
          WHERE idempotency_key = ? AND wallet_kind = ?`).bind(`public-room-entry:${row.code}:${player.seat}`, walletKind).first<{ amount_santim: number }>();
        if (!hold || hold.amount_santim !== -player.reserved_units || player.reserved_units !== row.entry_credits * 100) {
          return reply({ error: 'The entry-fund record is incomplete; settlement is held for reconciliation.' }, 503);
        }
      }
      const payoutSantim = calculated.payoutTenths * 10;
      const payouts = winner === 'draw'
        ? players.map((player) => ({ player, amount: Math.floor(payoutSantim / players.length) + (player.seat === 0 ? payoutSantim % players.length : 0) }))
        : players.map((player) => ({ player, amount: player.seat === winner ? payoutSantim : 0 }));
      for (const payout of payouts) {
        if (payout.amount && !(await this.creditWallet(payout.player.user_id, payout.amount, 'match_payout', `public-room-payout:${row.code}:${payout.player.user_id}`, input.matchId, walletKind))) {
          return reply({ error: 'The result is verified, but its wallet payout is pending reconciliation.' }, 503);
        }
      }
    }
    const settled = this.state.storage.transactionSync(() => {
      const current = this.roomRow(row.id);
      if (!current || current.status === 'COMPLETED') return false;
      if (current.status !== 'SETTLING') return false;
      const feeTenths = calculated.poolTenths - calculated.payoutTenths;
      this.state.storage.sql.exec(`UPDATE public_rooms SET status = 'COMPLETED', pool_tenths = ?, fee_tenths = ?,
        payout_tenths = ?, winner = ?, settled_at = ? WHERE id = ? AND status = 'SETTLING'`,
        calculated.poolTenths, feeTenths, calculated.payoutTenths, winner === 'draw' ? -1 : winner, Date.now(), row.id);
      this.state.storage.sql.exec('UPDATE public_room_players SET reserved_units = 0 WHERE room_id = ?', row.id);
      this.recordEvent(row.id, null, 'MATCH_SETTLED', { winner, poolTenths: calculated.poolTenths, payoutTenths: calculated.payoutTenths, feeTenths, walletKind: row.wallet_kind });
      return true;
    });
    if (!settled && this.roomRow(row.id)?.status !== 'COMPLETED') return reply({ error: 'Settlement is pending reconciliation.' }, 503);
    this.broadcast();
    return reply({ settled, alreadySettled: !settled, room: this.roomView(row.id) });
  }

  private async voidMatch(request: Request): Promise<Response> {
    const input = await request.json().catch(() => null) as { code?: unknown; matchId?: unknown } | null;
    if (!input || typeof input.code !== 'string' || typeof input.matchId !== 'string') return reply({ error: 'Match reference is invalid.' }, 400);
    const row = this.roomRow(input.code.toUpperCase());
    if (!row || row.match_id !== input.matchId) return reply({ error: 'Public match was not found.' }, 404);
    const record = await this.env.DB.prepare('SELECT room_id, status FROM matches WHERE id = ?').bind(input.matchId).first<{ room_id: string; status: string }>();
    if (!record || record.room_id !== row.id || record.status !== 'voided') return reply({ error: 'The game service has not voided this match.' }, 409);
    return this.refundVoidedMatch(row.id, input.matchId);
  }

  private async refundVoidedMatch(roomId: string, matchId: string): Promise<Response> {
    const cancelled = this.state.storage.transactionSync(() => {
      const current = this.roomRow(roomId);
      if (!current || current.match_id !== matchId) return false;
      if (current.status === 'CANCELLED') return true;
      if (current.status !== 'IN_PROGRESS') return false;
      this.state.storage.sql.exec("UPDATE public_rooms SET status = 'CANCELLED' WHERE id = ? AND status = 'IN_PROGRESS'", roomId);
      this.recordEvent(roomId, null, 'MATCH_VOIDED_REFUND_STARTED', { matchId });
      return true;
    });
    if (!cancelled) return reply({ error: 'Public match is no longer eligible for a refund.' }, 409);
    const refunded = await this.refundRoom(roomId);
    this.broadcast();
    if (!refunded) return reply({ error: 'The match was voided, but its wallet refund is pending reconciliation.' }, 503);
    return reply({ refunded: true, room: this.roomView(roomId) });
  }

  private async reconcile(): Promise<Response> {
    this.state.storage.sql.exec(`UPDATE public_room_players SET disconnected_at = COALESCE(disconnected_at, ?)
      WHERE disconnected_at IS NULL AND room_id IN (SELECT id FROM public_rooms WHERE status IN ('COMPLETED','CANCELLED','EXPIRED'))`, Date.now());
    const rows = this.state.storage.sql.exec<{ id: string; match_id: string }>("SELECT id, match_id FROM public_rooms WHERE status IN ('IN_PROGRESS','SETTLING') AND match_id IS NOT NULL ORDER BY created_at LIMIT 100").toArray();
    let settled = 0;
    for (const row of rows) {
      const result = await this.settle(new Request('https://market/settle', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: row.id, matchId: row.match_id }) }));
      if (result.ok) {
        const data = await result.json() as { settled?: boolean };
        if (data.settled) settled++;
      }
    }
    const refunds = this.state.storage.sql.exec<{ id: string }>(`SELECT DISTINCT r.id FROM public_rooms r
      JOIN public_room_players p ON p.room_id = r.id WHERE r.status IN ('CANCELLED','EXPIRED') AND p.reserved_units > 0 LIMIT 100`).toArray();
    let refunded = 0;
    for (const room of refunds) if (await this.refundRoom(room.id)) refunded++;
    this.broadcast();
    return reply({ checked: rows.length, settled, refundsChecked: refunds.length, refundsReturned: refunded });
  }

  private async adminRooms(gameId: string | null): Promise<Response> {
    if (gameId && !isMarketplaceGame(gameId)) return reply({ error: 'Game filter is invalid.' }, 400);
    const filter = gameId ? 'WHERE game_id = ?' : '';
    const params = gameId ? [gameId] : [];
    const rows = this.state.storage.sql.exec<RoomRow>(`SELECT * FROM public_rooms ${filter} ORDER BY created_at DESC LIMIT 100`, ...params).toArray();
    const stats = this.state.storage.sql.exec<{ status: PublicStatus; count: number; volume: number; players: number }>(`SELECT status, COUNT(*) AS count,
      SUM(CASE WHEN status = 'COMPLETED' AND wallet_kind = 'real' THEN pool_tenths ELSE 0 END) AS volume,
      SUM(player_count) AS players FROM public_rooms ${filter} GROUP BY status`, ...params).toArray();
    const counts: Record<string, number> = { total: 0, active: 0, waiting: 0, full: 0, inProgress: 0, completed: 0, cancelled: 0, expired: 0, realVolumeEtb: 0, averagePlayers: 0 };
    for (const stat of stats) {
      counts.total += stat.count;
      if (stat.status === 'WAITING') counts.waiting = stat.count;
      if (stat.status === 'FULL') counts.full = stat.count;
      if (stat.status === 'IN_PROGRESS' || stat.status === 'STARTING' || stat.status === 'SETTLING') counts.inProgress += stat.count;
      if (stat.status === 'COMPLETED') counts.completed = stat.count;
      if (stat.status === 'CANCELLED') counts.cancelled = stat.count;
      if (stat.status === 'EXPIRED') counts.expired = stat.count;
      if (['WAITING', 'FULL', 'STARTING', 'IN_PROGRESS', 'SETTLING'].includes(stat.status)) counts.active += stat.count;
      counts.realVolumeEtb += credits(stat.volume || 0);
    }
    const totalPlayers = stats.reduce((sum, item) => sum + item.players, 0);
    counts.averagePlayers = counts.total ? Math.round((totalPlayers / counts.total) * 100) / 100 : 0;
    const audit = this.state.storage.sql.exec<{ admin_user_id: number; action: string; entity_id: string | null; payload_json: string; created_at: number }>(
      'SELECT admin_user_id, action, entity_id, payload_json, created_at FROM marketplace_admin_audit ORDER BY id DESC LIMIT 50',
    ).toArray().map((event) => ({ adminId: event.admin_user_id, action: event.action, entityId: event.entity_id, detail: JSON.parse(event.payload_json), createdAt: event.created_at }));
    return reply({ stats: counts, settings: this.settings(), practice: await this.practiceSettings(), rooms: rows.map((row) => this.roomView(row.id)).filter(Boolean), audit });
  }

  private adminRoom(id: string): Response {
    const row = this.roomRow(id.toUpperCase());
    if (!row) return reply({ error: 'Public room not found.' }, 404);
    const events = this.state.storage.sql.exec<{ event_type: string; actor_user_id: number | null; payload_json: string; created_at: number }>(
      'SELECT event_type, actor_user_id, payload_json, created_at FROM public_room_events WHERE room_id = ? ORDER BY id DESC LIMIT 100', row.id,
    ).toArray().map((event) => ({ type: event.event_type, actorId: event.actor_user_id, detail: JSON.parse(event.payload_json), createdAt: event.created_at }));
    return reply({ room: this.roomView(row.id), events });
  }

  private async updateSettings(request: Request): Promise<Response> {
    const input = await request.json().catch(() => null);
    const settings = validateMarketplaceSettings(input);
    if (!settings) return reply({ error: 'Settings are invalid. Check entry amounts, waiting time and maximum.' }, 400);
    const adminId = Number(request.headers.get('X-Market-Admin'));
    if (!Number.isSafeInteger(adminId) || adminId <= 0) return reply({ error: 'Administrator identity is missing.' }, 401);
    this.state.storage.transactionSync(() => {
      this.state.storage.sql.exec('UPDATE marketplace_settings SET settings_json = ?, updated_at = ? WHERE singleton = 1', JSON.stringify(settings), Date.now());
      this.adminAudit(adminId, 'MARKETPLACE_SETTINGS_CHANGED', null, settings);
    });
    await this.scheduleAlarm();
    return reply({ settings });
  }

  private async connect(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return reply({ error: 'WebSocket upgrade required.' }, 426);
    const url = new URL(request.url);
    const gameId = url.searchParams.get('gameId') || '';
    const practice = url.searchParams.get('practice') === '1';
    if (!isMarketplaceGame(gameId)) return reply({ error: 'Game filter is invalid.' }, 400);
    if (gameId === 'poker') return reply({ error: 'American Texas is coming soon.' }, 409);
    const userId = Number(request.headers.get('X-Market-User') || 0);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.serializeAttachment({ gameId, userId: Number.isSafeInteger(userId) ? userId : 0, practice });
    this.state.acceptWebSocket(server, [`market:${gameId}:${practice ? 'practice' : 'regular'}`]);
    try { server.send(JSON.stringify(this.snapshot(gameId, userId, practice))); } catch { server.close(1011, 'Unable to load room list'); }
    return new Response(null, { status: 101, webSocket: client });
  }

  private async connectCounts(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return reply({ error: 'WebSocket upgrade required.' }, 426);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.serializeAttachment({ countsOnly: true });
    this.state.acceptWebSocket(server, ['market:counts']);
    try { server.send(JSON.stringify({ type: 'counts', counts: this.playerCounts(), serverTime: Date.now() })); }
    catch { server.close(1011, 'Unable to load player counts'); }
    return new Response(null, { status: 101, webSocket: client });
  }

  private async presence(request: Request): Promise<Response> {
    const input = await request.json().catch(() => null) as { userId?: unknown; connected?: unknown } | null;
    const userId = Number(input?.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0 || typeof input?.connected !== 'boolean') return reply({ error: 'Presence details are invalid.' }, 400);
    const now = Date.now();
    if (input.connected) {
      this.state.storage.sql.exec(`UPDATE public_room_players SET disconnected_at = NULL
        WHERE user_id = ? AND room_id IN (SELECT id FROM public_rooms WHERE status IN ('WAITING','FULL','STARTING','IN_PROGRESS','SETTLING'))`, userId);
    } else {
      this.state.storage.sql.exec(`UPDATE public_room_players SET disconnected_at = COALESCE(disconnected_at, ?)
        WHERE user_id = ? AND room_id IN (SELECT id FROM public_rooms WHERE status IN ('WAITING','FULL','STARTING','IN_PROGRESS','SETTLING'))`, now, userId);
    }
    this.broadcast();
    return reply({ ok: true, counts: this.playerCounts() });
  }

  private snapshot(gameId: string, userId: number, practice = false): unknown {
    return { type: 'market', rooms: this.waitingRooms(gameId, this.moneyActive, practice), ownRoom: practice ? null : userId > 0 ? this.myRoom(userId, gameId) : null, counts: this.countsForBroadcast(), serverTime: Date.now() };
  }

  private broadcast(): void {
    for (const socket of this.state.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as { gameId?: string; userId?: number; countsOnly?: boolean; practice?: boolean } | null;
      try {
        if (attachment?.countsOnly) socket.send(JSON.stringify({ type: 'counts', counts: this.countsForBroadcast(), serverTime: Date.now() }));
        else if (attachment?.gameId) socket.send(JSON.stringify(this.snapshot(attachment.gameId, attachment.userId || 0, attachment.practice === true)));
      } catch { socket.close(1011, 'Unable to send room update'); }
    }
  }

  private countsCache: { at: number; counts: Record<string, number> } | null = null;

  private countsForBroadcast(): Record<string, number> {
    const now = Date.now();
    if (this.countsCache && now - this.countsCache.at < 900) return this.countsCache.counts;
    const counts = this.playerCounts();
    this.countsCache = { at: now, counts };
    return counts;
  }

  private playerCounts(): Record<string, number> {
    const now = Date.now();
    const graceStart = now - 45_000;
    // House bots are seated like ordinary players, so they count toward the lobby's
    // live-player totals. Otherwise a busy bot lobby would still read as empty.
    const rows = this.state.storage.sql.exec<{ game_id: string; players: number }>(
      `SELECT r.game_id, COUNT(DISTINCT p.user_id) AS players
       FROM public_room_players p JOIN public_rooms r ON r.id = p.room_id
       WHERE ((r.status = 'WAITING' AND r.game_ready = 1 AND r.expires_at > ?)
          OR r.status IN ('FULL', 'STARTING', 'IN_PROGRESS', 'SETTLING'))
         AND (p.disconnected_at IS NULL OR p.disconnected_at >= ?)
       GROUP BY r.game_id`,
      now, graceStart,
    ).toArray();
    const counts: Record<string, number> = { ludo: 0, checkers: 0, xo: 0, poker: 0 };
    for (const row of rows) counts[row.game_id] = Number(row.players) || 0;
    return counts;
  }

  private waitingRooms(gameId: string | null, moneyActive = this.moneyActive, practice = false): MarketRoom[] {
    if (practice && !this.practiceActive) return [];
    const now = Date.now();
    // Ludo house tables are shown as ordinary rooms, so they belong in the main list.
    const practiceClause = practice ? 'AND is_practice = 1' : gameId === 'ludo' ? '' : 'AND is_practice = 0';
    const visibility = moneyActive ? "AND wallet_kind IN ('free','real','demo')" : "AND wallet_kind = 'free'";
    const rows = gameId && isMarketplaceGame(gameId)
      ? this.state.storage.sql.exec<RoomRow>(`SELECT * FROM public_rooms WHERE status = 'WAITING' AND game_ready = 1 AND expires_at > ? AND game_id = ? AND game_id != 'poker' ${practiceClause} ${visibility} ORDER BY created_at DESC LIMIT 100`, now, gameId).toArray()
      : this.state.storage.sql.exec<RoomRow>(`SELECT * FROM public_rooms WHERE status = 'WAITING' AND game_ready = 1 AND expires_at > ? AND game_id != 'poker' ${practiceClause} ${visibility} ORDER BY created_at DESC LIMIT 100`, now).toArray();
    return rows.map((row) => this.roomView(row.id)!).filter(Boolean);
  }

  private myRoom(userId: number, gameId: string | null): MarketRoom | null {
    if (!Number.isSafeInteger(userId) || userId <= 0 || gameId === 'poker') return null;
    const now = Date.now();
    const row = gameId && isMarketplaceGame(gameId)
      ? this.state.storage.sql.exec<{ room_id: string }>(`SELECT p.room_id FROM public_room_players p JOIN public_rooms r ON r.id = p.room_id
        WHERE p.user_id = ? AND r.game_id = ? AND r.status IN ('WAITING','FULL','STARTING','IN_PROGRESS','SETTLING')
        AND (r.status <> 'WAITING' OR r.expires_at > ?) ORDER BY p.joined_at DESC LIMIT 1`, userId, gameId, now).toArray()[0]
      : this.state.storage.sql.exec<{ room_id: string }>(`SELECT p.room_id FROM public_room_players p JOIN public_rooms r ON r.id = p.room_id
        WHERE p.user_id = ? AND r.status IN ('WAITING','FULL','STARTING','IN_PROGRESS','SETTLING')
        AND (r.status <> 'WAITING' OR r.expires_at > ?) ORDER BY p.joined_at DESC LIMIT 1`, userId, now).toArray()[0];
    return row ? this.roomViewForUser(row.room_id, userId) : null;
  }

  private roomRow(id: string): RoomRow | null {
    return this.state.storage.sql.exec<RoomRow>('SELECT * FROM public_rooms WHERE id = ?', id).toArray()[0] || null;
  }

  private roomView(id: string): MarketRoom | null {
    const row = this.roomRow(id);
    if (!row) return null;
    const players = this.state.storage.sql.exec<PlayerRow>('SELECT user_id, display_name, seat, reserved_units FROM public_room_players WHERE room_id = ? ORDER BY seat', id).toArray();
    const expected = isFundedWalletKind(row.wallet_kind) ? calculateSettlement(row.entry_credits, row.capacity) : { poolTenths: 0, payoutTenths: 0, perWinnerTenths: 0 };
    let options: Record<string, unknown> = {};
    try { options = JSON.parse(row.options_json) as Record<string, unknown>; } catch { /* Keep malformed stored options out of the response. */ }
    // Rooms created before tiers existed fall back to the bot's roster tier, so the
    // lobby label is correct immediately without waiting for a table recycle.
    const practiceTier = row.is_practice === 1 && row.game_id === 'ludo'
      ? (isLudoTier(options.practiceTier) ? options.practiceTier : row.bot_id ? ludoTierForBot(row.bot_id) : ludoTierForStake(row.entry_credits))
      : undefined;
    return {
      id: row.id, code: row.code, gameId: row.game_id, creatorName: row.creator_name,
      creatorAvatar: (row.creator_name.trim()[0] || 'P').toUpperCase(),
      creatorAvatarUrl: `/api/avatar/${row.creator_id}`,
      players: players.map((player) => ({ name: player.display_name, avatar: (player.display_name.trim()[0] || 'P').toUpperCase(), avatarUrl: `/api/avatar/${player.user_id}`, seat: player.seat })),
      playerCount: row.player_count, capacity: row.capacity, entryCredits: row.wallet_kind === 'free' && !row.is_practice ? 0 : row.entry_credits,
      poolCredits: credits(row.status === 'COMPLETED' ? row.pool_tenths : expected.poolTenths),
      payoutCredits: credits(row.status === 'COMPLETED' ? row.payout_tenths : expected.payoutTenths),
      mode: row.game_id === 'ludo'
        ? `Classic · ${Number(options.crownTarget) || 4} ${Number(options.crownTarget) === 1 ? 'crown' : 'crowns'}`
        : row.is_practice ? `Practice vs BOT · ${row.entry_credits} ETB` : row.game_id === 'poker' ? 'Heads-up' : row.game_id === 'checkers' ? 'American · two players' : 'Classic · two players',
      options, status: row.status, createdAt: row.created_at, expiresAt: row.expires_at,
      matchId: row.match_id, winner: row.winner === -1 ? null : row.winner, walletKind: row.wallet_kind,
      isPractice: row.is_practice === 1, practiceSkill: Number(options.practiceSkill) || DEFAULT_PRACTICE_BOT_SETTINGS.skill,
      ...(practiceTier ? { practiceTier } : {}),
    };
  }

  private roomViewForUser(id: string, userId: number): MarketRoom | null {
    const room = this.roomView(id);
    if (!room) return null;
    const player = this.state.storage.sql.exec<{ seat: number }>('SELECT seat FROM public_room_players WHERE room_id = ? AND user_id = ?', id, userId).toArray()[0];
    return player ? { ...room, viewerSeat: player.seat, viewerIsCreator: this.roomRow(id)?.creator_id === userId } : room;
  }

  private isPlayer(roomId: string, userId: number): boolean {
    return Boolean(this.state.storage.sql.exec('SELECT 1 FROM public_room_players WHERE room_id = ? AND user_id = ?', roomId, userId).toArray().length);
  }

  private recordEvent(roomId: string, actor: number | null, event: string, payload: unknown): void {
    this.state.storage.sql.exec('INSERT INTO public_room_events (room_id, actor_user_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)', roomId, actor, event, JSON.stringify(payload), Date.now());
  }

  private adminAudit(adminId: number, action: string, entityId: string | null, payload: unknown): void {
    this.state.storage.sql.exec('INSERT INTO marketplace_admin_audit (admin_user_id, action, entity_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?)', adminId, action, entityId, JSON.stringify(payload), Date.now());
  }

  private async refundRoom(roomId: string): Promise<boolean> {
    const room = this.roomRow(roomId);
    if (!room) return false;
    const players = this.state.storage.sql.exec<PlayerRow>('SELECT user_id, display_name, seat, reserved_units FROM public_room_players WHERE room_id = ? AND reserved_units > 0', roomId).toArray();
    for (const player of players) {
      if (isFundedWalletKind(room.wallet_kind) && !(await this.refundWallet(player.user_id, player.reserved_units, `public-room-entry:${room.code}:${player.seat}`, room.code, room.wallet_kind))) {
        this.recordEvent(roomId, null, 'WALLET_REFUND_PENDING', { userId: player.user_id, seat: player.seat });
        return false;
      }
      this.state.storage.sql.exec('UPDATE public_room_players SET reserved_units = 0 WHERE room_id = ? AND user_id = ? AND reserved_units = ?', roomId, player.user_id, player.reserved_units);
    }
    if (players.length) this.recordEvent(roomId, null, isFundedWalletKind(room.wallet_kind) ? 'WALLET_FUNDS_RETURNED' : 'LEGACY_PREVIEW_ROOM_CLOSED', { players: players.length });
    return true;
  }

  private async cancelBySystem(roomId: string, reason: string, cancelGameRoom = true): Promise<void> {
    const row = this.roomRow(roomId);
    if (!row) return;
    const shouldClose = this.state.storage.transactionSync(() => {
      const current = this.roomRow(roomId);
      if (!current || current.status === 'COMPLETED' || current.status === 'SETTLING') return false;
      if (current.status === 'CANCELLED' || current.status === 'EXPIRED') return true;
      this.state.storage.sql.exec("UPDATE public_rooms SET status = 'CANCELLED' WHERE id = ?", roomId);
      this.recordEvent(roomId, null, 'ROOM_CANCELLED_BY_SYSTEM', { reason });
      return true;
    });
    if (!shouldClose) return;
    if (!(await this.refundRoom(roomId))) this.recordEvent(roomId, null, 'WALLET_REFUND_PENDING', { reason });
    if (cancelGameRoom) await this.cancelGameRoom(row.code);
    this.broadcast();
  }

  private async expireRoom(roomId: string): Promise<void> {
    const row = this.roomRow(roomId);
    if (!row) return;
    const expired = this.state.storage.transactionSync(() => {
      const current = this.roomRow(roomId);
      if (!current) return false;
      if (current.status === 'EXPIRED') return true;
      const expirable = current.status === 'WAITING' || (current.status === 'STARTING' && current.game_ready === 0);
      if (!expirable || current.expires_at > Date.now()) return false;
      this.state.storage.sql.exec("UPDATE public_rooms SET status = 'EXPIRED' WHERE id = ?", roomId);
      this.recordEvent(roomId, null, 'ROOM_EXPIRED', {});
      return true;
    });
    if (!expired) return;
    if (!(await this.refundRoom(roomId))) this.recordEvent(roomId, null, 'WALLET_REFUND_PENDING', { reason: 'ROOM_EXPIRED' });
    await this.cancelGameRoom(row.code);
    await this.scheduleAlarm();
    this.broadcast();
  }

  private async cancelGameRoom(code: string): Promise<void> {
    const stub = this.env.GAME_ROOM.get(this.env.GAME_ROOM.idFromName(code));
    await stub.fetch('https://room/cancel-public', { method: 'POST' }).catch(() => undefined);
  }

  /** Keep the Durable Object copy of a recycled table alive for its new window. */
  private async extendGameRoom(code: string, expiresAt: number, delayMinMs: number, delayMaxMs: number): Promise<void> {
    const stub = this.env.GAME_ROOM.get(this.env.GAME_ROOM.idFromName(code));
    await stub.fetch('https://room/extend-public', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expiresAt, delayMinMs, delayMaxMs }),
    }).catch(() => undefined);
  }

  private async scheduleAlarm(): Promise<void> {
    const next = this.state.storage.sql.exec<{ expires_at: number }>(
      "SELECT MIN(expires_at) AS expires_at FROM public_rooms WHERE status = 'WAITING' OR (status = 'STARTING' AND game_ready = 0)",
    ).toArray()[0]?.expires_at;
    const nextTopUp = this.practiceActive && this.lastPracticeGame && this.isLobbyActive() ? Date.now() + 20_000 : null;
    const target = typeof next === 'number'
      ? nextTopUp === null ? Math.max(Date.now() + 1000, next) : Math.min(Math.max(Date.now() + 1000, next), nextTopUp)
      : nextTopUp;
    if (target === null) await this.state.storage.deleteAlarm();
    else await this.state.storage.setAlarm(target);
  }
}
