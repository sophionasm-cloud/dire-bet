import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { botMove, initXO, applyXO, type XOState } from '@dire-bet/engines/xo';
import { PUBLIC_GAMES, type GameId } from '@dire-bet/shared';
import { languageNames, translate, type Language, type TranslationKey } from './i18n';
import { xoRules } from './i18n/rules';
import { CheckersPractice, LudoPractice, PokerPractice } from './games/PracticeGames';
import { OnlineMatches, OnlineRoom, type RoomConfig } from './games/OnlineXO';
import { DireBetLoading } from './games/DireBetLoading';
import PublicRoomLobby, { type RoomAlertPrefs } from './games/PublicRoomLobby';
import { PlayerAvatar } from './games/PlayerAvatar';
import type { MarketplaceRoom } from './games/marketplaceTypes';
import WalletApp from './wallet/WalletApp';
import WalletBalancePill from './WalletBalancePill';
import ReferralCard from './referral/ReferralCard';
import PublicContent from './content/PublicContent';
import { clearAuth, installAuthFetch, isSignedOut, onAuthChange, readAccessToken, readRefreshToken, refreshSession, storeAuth } from './authClient';

const AdminApp = lazy(() => import('./admin/AdminApp'));
const AgentApp = lazy(() => import('./agent/AgentApp'));

type Page = 'home'|'matches'|'online'|'lobby'|'wallet'|'rank'|'menu'|'account'|'login'|GameId;
type Category = 'all'|'board'|'cards'|'quick';
type Game = (typeof PUBLIC_GAMES)[number];
type Overlay = 'language'|'menu'|'support'|'notifications'|'terms'|'privacy'|'rules'|null;
type Account = { webUsername: string | null; phoneShared: boolean; avatarUrl?: string | null };
type RoomAlertItem = { id: string; kind: 'room' | 'many'; code?: string; entryCredits?: number; count?: number };

const DEFAULT_ROOM_ALERTS: RoomAlertPrefs = { enabled: false, minEtb: 30, maxEtb: 10000 };

function readStoredRoomAlerts(): RoomAlertPrefs {
  try {
    const raw = localStorage.getItem('direbet.roomAlertPrefs');
    if (!raw) return DEFAULT_ROOM_ALERTS;
    const parsed = JSON.parse(raw) as Partial<RoomAlertPrefs>;
    const rawMin = typeof parsed.minEtb === 'number' ? parsed.minEtb : 30;
    const rawMax = typeof parsed.maxEtb === 'number' ? parsed.maxEtb : 10000;
    return {
      enabled: parsed.enabled === true,
      minEtb: rawMin === 10 ? 30 : rawMin,
      maxEtb: rawMax === 10 ? 30 : rawMax,
    };
  } catch {
    return DEFAULT_ROOM_ALERTS;
  }
}

const languageCodes: Record<Language, string> = { en: 'EN', am: 'AM', so: 'SO', om: 'OM' };
type HomeFilter = { value: Category; labelKey: TranslationKey };
const homeFilters: HomeFilter[] = [
  { value: 'all', labelKey: 'filterAll' },
  { value: 'board', labelKey: 'categoryBoard' },
  { value: 'cards', labelKey: 'categoryCards' },
  { value: 'quick', labelKey: 'categoryQuick' },
];
const languageCodeKeys: Record<Language, TranslationKey> = { en: 'langShortEn', am: 'langShortAm', so: 'langShortSo', om: 'langShortOm' };
const gameCategoryKeys: Record<'board' | 'cards' | 'quick', TranslationKey> = { board: 'categoryBoard', cards: 'categoryCards', quick: 'categoryQuick' };
function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const };
  const paths: Record<string, ReactNode> = {
    home: <><path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9M9 20v-6h6v6"/></>,
    matches: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 9h.01M16 9h.01M8 15h.01M16 15h.01"/></>,
    wallet: <><rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18M16 14h2"/><path d="M6 5V3h12v2"/></>,
    rank: <><path d="M8 21h8M12 17v4M5 4h14l-1 8a6 6 0 0 1-12 0L5 4Z"/><path d="M5 7H3v3a4 4 0 0 0 4 4M19 7h2v3a4 4 0 0 1-4 4"/></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16"/></>,
    globe: <><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></>,
    bell: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></>,
    close: <><path d="m6 6 12 12M18 6 6 18"/></>,
    chevron: <path d="m9 18 6-6-6-6"/>,
    chevronDown: <path d="m6 9 6 6 6-6"/>,
    plus: <path d="M12 5v14M5 12h14"/>,
    person: <><circle cx="12" cy="8" r="3.2"/><path d="M5 20a7 7 0 0 1 14 0"/></>,
    question: <><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 1 1 4.7 1.5c-1.2 1.1-2.2 1.6-2.2 3.1M12 17.5h.01"/></>,
    back: <><path d="m14 5-7 7 7 7M7 12h13"/></>,
    copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></>,
    settings: <><circle cx="12" cy="12" r="3.1"/><path d="M12 2.6v2.3M12 19.1v2.3M2.6 12h2.3M19.1 12h2.3M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6"/></>,
    logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/></>,
  };
  return <svg {...common}>{paths[name] || paths.question}</svg>;
}

function GameArt({ id }: { id: string }) {
  if (id === 'ethiopian-41') return <div className="art art-disabled"><span>41</span></div>;
  return <div className={`art art-${id} art-poster`} aria-hidden="true">
    <img src={posterSrc(id)} alt="" loading="lazy" decoding="async" />
  </div>;
}

function posterSrc(id: string): string {
  return id === 'checkers' ? '/posters/checkers.svg' : id === 'poker' ? '/posters/american-texas-coming-soon.svg' : `/posters/${id}.jpg`;
}

function App() {
  const requestedParams = new URLSearchParams(location.search);
  const requestedPage = requestedParams.get('page');
  const initialPage: Page = requestedPage === 'wallet' || requestedPage === 'account' || requestedPage === 'login' || requestedPage === 'menu' || requestedPage === 'lobby' ? requestedPage : 'home';
  const telegramInitData = window.Telegram?.WebApp?.initData || '';
  const telegramMiniApp = Boolean(telegramInitData);
  const [language, setLanguage] = useState<Language>(() => {
    const saved = localStorage.getItem('direbet.language') as Language | null;
    return saved && ['en','am','so','om'].includes(saved) ? saved : 'am';
  });
  const [page, setPage] = useState<Page>(() => initialPage);
  const [walletInitialView, setWalletInitialView] = useState<'deposit' | undefined>(() => requestedParams.get('view') === 'deposit' ? 'deposit' : undefined);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [onboarding, setOnboarding] = useState(() => !telegramMiniApp && !localStorage.getItem('direbet.onboarded') && requestedPage !== 'account' && requestedPage !== 'login');
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [category, setCategory] = useState<Category>('all');
  const [selected, setSelected] = useState<Game | null>(null);
  const [lobbyGameId, setLobbyGameId] = useState<GameId>('ludo');
  const [round, setRound] = useState(0);
  const [recent, setRecent] = useState<string[]>(() => JSON.parse(localStorage.getItem('direbet.recent') || '[]') as string[]);
  const [reduceEffects, setReduceEffects] = useState(() => localStorage.getItem('direbet.reduceEffects') === 'true');
  const tgInitialUser = window.Telegram?.WebApp?.initDataUnsafe?.user;
  const tgInitialName = [tgInitialUser?.first_name?.trim(), tgInitialUser?.last_name?.trim()].filter(Boolean).join(' ').trim();
  const [displayName, setDisplayName] = useState(() => tgInitialName || 'Guest');
  const [playerCounts, setPlayerCounts] = useState<Record<string, number>>({});
  const [sessionToken, setSessionToken] = useState<string | null>(() => isSignedOut() ? null : readAccessToken());
  const [account, setAccount] = useState<Account | null>(null);
  const [telegramAuthError, setTelegramAuthError] = useState(() => isSignedOut());
  const [telegramAuthAttempt, setTelegramAuthAttempt] = useState(0);
  const [accountUsername, setAccountUsername] = useState('');
  const [accountPin, setAccountPin] = useState('');
  const [accountMessage, setAccountMessage] = useState('');
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPin, setLoginPin] = useState('');
  const [loginMessage, setLoginMessage] = useState('');
  const [roomConfig, setRoomConfig] = useState<RoomConfig | null>(null);
  const [joiningRoom, setJoiningRoom] = useState(false);
  const [xo, setXo] = useState<XOState>(() => initXO());
  const [notice, setNotice] = useState('');
  const [ludoTutorial, setLudoTutorial] = useState(false);
  const [roomAlertPrefs, setRoomAlertPrefs] = useState<RoomAlertPrefs>(() => readStoredRoomAlerts());
  const [queuedRoomAlerts, setQueuedRoomAlerts] = useState<RoomAlertItem[]>([]);
  const [activeRoomAlert, setActiveRoomAlert] = useState<RoomAlertItem | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [accountAvatarUrl, setAccountAvatarUrl] = useState<string | null>(null);
  const privateInviteAttempt = useRef('');
  const profileRef = useRef<HTMLDivElement | null>(null);
  const t = useCallback((key: TranslationKey) => translate(language, key), [language]);
  const telegramAuthPending = Boolean(telegramMiniApp && !sessionToken && !telegramAuthError);
  const alertsInitializedRef = useRef(false);
  const seenRoomIdsRef = useRef<Set<string>>(new Set());
  const prevEligibleCountRef = useRef(0);
  const lastManyRoomsAlertAtRef = useRef(0);
  const isPlayingGame = page === 'online' || page === 'ludo' || page === 'checkers' || page === 'poker' || page === 'xo';
  const hasRoomAlerts = Boolean(activeRoomAlert) || queuedRoomAlerts.length > 0;

  const dispatchRoomAlert = useCallback((item: RoomAlertItem) => {
    if (isPlayingGame) {
      setQueuedRoomAlerts((current) => {
        if (current.some((entry) => entry.id === item.id)) return current;
        return [...current.slice(-4), item];
      });
      return;
    }
    setActiveRoomAlert(item);
  }, [isPlayingGame]);

  const processLudoRoomsForAlerts = useCallback((rooms: MarketplaceRoom[]) => {
    if (!roomAlertPrefs.enabled) {
      alertsInitializedRef.current = false;
      seenRoomIdsRef.current.clear();
      prevEligibleCountRef.current = 0;
      return;
    }
    const eligible = rooms.filter((room) => (
      room.gameId === 'ludo'
      && room.status === 'WAITING'
      && room.entryCredits >= roomAlertPrefs.minEtb
      && room.entryCredits <= roomAlertPrefs.maxEtb
    ));
    const now = Date.now();
    if (!alertsInitializedRef.current) {
      eligible.forEach((room) => seenRoomIdsRef.current.add(room.id));
      prevEligibleCountRef.current = eligible.length;
      alertsInitializedRef.current = true;
      if (eligible.length > 5 && now - lastManyRoomsAlertAtRef.current > 10 * 60 * 1000) {
        lastManyRoomsAlertAtRef.current = now;
        dispatchRoomAlert({ id: `many-${Math.floor(now / 60_000)}`, kind: 'many', count: eligible.length });
      }
      return;
    }
    const newRooms = eligible.filter((room) => !seenRoomIdsRef.current.has(room.id));
    eligible.forEach((room) => seenRoomIdsRef.current.add(room.id));

    if (prevEligibleCountRef.current <= 5 && eligible.length > 5 && now - lastManyRoomsAlertAtRef.current > 10 * 60 * 1000) {
      lastManyRoomsAlertAtRef.current = now;
      dispatchRoomAlert({ id: `many-${Math.floor(now / 60_000)}`, kind: 'many', count: eligible.length });
    } else if (newRooms.length > 0) {
      const latest = newRooms[0];
      dispatchRoomAlert({ id: `room-${latest.id}`, kind: 'room', code: latest.code, entryCredits: latest.entryCredits });
    }
    prevEligibleCountRef.current = eligible.length;
  }, [roomAlertPrefs, dispatchRoomAlert]);

  const saveRoomAlertPrefs = useCallback(async (next: RoomAlertPrefs) => {
    if (sessionToken) {
      const response = await fetch('/api/public-rooms/notifications', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify(next),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error || t('onlineDisconnected'));
    }
    setRoomAlertPrefs(next);
    localStorage.setItem('direbet.roomAlertPrefs', JSON.stringify(next));
    alertsInitializedRef.current = false;
    seenRoomIdsRef.current.clear();
    prevEligibleCountRef.current = 0;
    setNotice(t('notifSaved'));
    window.setTimeout(() => setNotice(''), 2500);
  }, [sessionToken, t]);

  useEffect(() => {
    if (!sessionToken) return;
    let live = true;
    fetch('/api/public-rooms/notifications', { headers: { Authorization: `Bearer ${sessionToken}` } })
      .then(async (res) => res.ok ? await res.json() as Partial<RoomAlertPrefs> : null)
      .then((prefs) => {
        if (!live || !prefs) return;
        const rawMin = typeof prefs.minEtb === 'number' ? prefs.minEtb : 30;
        const rawMax = typeof prefs.maxEtb === 'number' ? prefs.maxEtb : 10000;
        const next: RoomAlertPrefs = {
          enabled: prefs.enabled === true,
          minEtb: rawMin === 10 ? 30 : rawMin,
          maxEtb: rawMax === 10 ? 30 : rawMax,
        };
        setRoomAlertPrefs(next);
        localStorage.setItem('direbet.roomAlertPrefs', JSON.stringify(next));
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [sessionToken]);

  useEffect(() => {
    if (page !== 'home') return;
    let live = true;
    let socket: WebSocket | null = null;
    let retry: number | null = null;
    const apply = (counts: unknown) => {
      if (live && counts && typeof counts === 'object') setPlayerCounts(counts as Record<string, number>);
    };
    const loadCounts = () => {
      fetch('/api/public-rooms/counts')
        .then(async (res) => res.ok ? await res.json() as { counts?: Record<string, number> } : null)
        .then((body) => apply(body?.counts))
        .catch(() => undefined);
    };
    const connect = () => {
      if (!live) return;
      try {
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        socket = new WebSocket(`${protocol}//${location.host}/ws/public-rooms/counts`);
        socket.onmessage = (event) => {
          try {
            const message = JSON.parse(String(event.data)) as { type?: string; counts?: Record<string, number> };
            if (message.type === 'counts') apply(message.counts);
          } catch { /* Ignore malformed lobby count messages. */ }
        };
        socket.onclose = () => { if (live) retry = window.setTimeout(connect, 5000); };
        socket.onerror = () => { socket?.close(); };
      } catch {
        if (live) retry = window.setTimeout(connect, 5000);
      }
    };
    loadCounts();
    connect();
    const id = window.setInterval(loadCounts, 8000);
    return () => {
      live = false;
      window.clearInterval(id);
      if (retry) window.clearTimeout(retry);
      socket?.close(1000, 'Leaving home');
    };
  }, [page]);

  useEffect(() => {
    if (!roomAlertPrefs.enabled || page === 'lobby') return;
    let live = true;
    const poll = () => {
      fetch('/api/public-rooms?gameId=ludo')
        .then(async (res) => res.ok ? await res.json() as { rooms?: MarketplaceRoom[] } : null)
        .then((body) => {
          if (live && body?.rooms) processLudoRoomsForAlerts(body.rooms);
        })
        .catch(() => undefined);
    };
    poll();
    const id = window.setInterval(poll, 8000);
    return () => { live = false; window.clearInterval(id); };
  }, [roomAlertPrefs.enabled, page, processLudoRoomsForAlerts]);

  useEffect(() => {
    if (isPlayingGame || activeRoomAlert || queuedRoomAlerts.length === 0) return;
    const nextAlert = queuedRoomAlerts.length > 5
      ? { id: `many-queued-${Date.now()}`, kind: 'many' as const, count: queuedRoomAlerts.length }
      : queuedRoomAlerts[queuedRoomAlerts.length - 1];
    setQueuedRoomAlerts([]);
    setActiveRoomAlert(nextAlert);
  }, [isPlayingGame, activeRoomAlert, queuedRoomAlerts]);

  useEffect(() => {
    if (!activeRoomAlert) return;
    const timer = window.setTimeout(() => setActiveRoomAlert(null), 6000);
    return () => window.clearTimeout(timer);
  }, [activeRoomAlert]);

  useEffect(() => {
    localStorage.setItem('direbet.language', language);
    document.documentElement.lang = language;
    document.documentElement.dataset.language = language;
  }, [language]);

  useEffect(() => installAuthFetch(), []);

  useEffect(() => onAuthChange((payload) => {
    if (!payload?.token) { setSessionToken(null); return; }
    setSessionToken(payload.token);
    if (payload.user?.displayName) setDisplayName(payload.user.displayName);
    if (payload.user?.avatarUrl) setAccountAvatarUrl(payload.user.avatarUrl);
  }), []);

  useEffect(() => {
    if (!profileOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) setProfileOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setProfileOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [profileOpen]);

  useEffect(() => {
    const check = () => {
      if (!readRefreshToken()) return;
      const expiresAt = Number(localStorage.getItem('direbet.sessionExpires') || 0);
      if (!expiresAt || expiresAt - Date.now() <= 5 * 60_000) void refreshSession();
    };
    const timer = window.setInterval(check, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    check();
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  useEffect(() => {
    const webApp = window.Telegram?.WebApp;
    if (!webApp) return;
    webApp.ready(); webApp.expand(); webApp.setHeaderColor('#000000'); webApp.setBackgroundColor('#000000');
    webApp.disableVerticalSwipes?.();
  }, []);

  useEffect(() => {
    if (!telegramInitData || sessionToken || isSignedOut()) return;
    let live = true;
    const previousRefresh = readRefreshToken();
    fetch('/api/auth/telegram', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: telegramInitData, ...(previousRefresh ? { refreshToken: previousRefresh } : {}) }) })
      .then(async (r) => { if (!r.ok) throw new Error(); return r.json() as Promise<{ token: string; refreshToken?: string; expiresIn?: number; user: { displayName?: string; avatarUrl?: string | null } }> })
      .then((data) => {
        if (!live) return;
        storeAuth(data);
        setSessionToken(data.token);
        setDisplayName(data.user.displayName || 'Player');
        if (data.user.avatarUrl) setAccountAvatarUrl(data.user.avatarUrl);
        setTelegramAuthError(false);
        setPage((current) => current === 'home' ? initialPage : current);
        const search = new URLSearchParams(location.search);
        search.delete('page');
        search.delete('view');
        history.replaceState(null, '', `${location.pathname}${search.toString() ? `?${search}` : ''}${location.hash}`);
      })
      .catch(() => { if (live) { setDisplayName('Guest'); setTelegramAuthError(true); } });
    return () => { live = false; };
  }, [telegramInitData, telegramAuthAttempt, sessionToken, initialPage]);

  useEffect(() => {
    if (!sessionToken) { setAccount(null); return; }
    let live = true;
    fetch('/api/me', { headers: { Authorization: `Bearer ${sessionToken}` } })
      .then(async (response) => {
        if (!response.ok) throw new Error('Session expired. Sign in again.');
        return response.json() as Promise<{ user: { displayName: string; webUsername: string | null; phoneShared: boolean; avatarUrl?: string | null } }>;
      })
      .then((data) => {
        if (!live) return;
        setAccount({ webUsername: data.user.webUsername, phoneShared: data.user.phoneShared, avatarUrl: data.user.avatarUrl });
        if (data.user.avatarUrl) setAccountAvatarUrl(data.user.avatarUrl);
        setDisplayName(data.user.displayName || 'Player');
        if (data.user.webUsername) setAccountUsername(data.user.webUsername);
      })
      .catch((cause) => {
        if (!live) return;
        clearAuth();
        setSessionToken(null);
        setAccount(null);
        setAccountMessage(cause instanceof Error ? cause.message : 'Sign in again to continue.');
      });
    return () => { live = false; };
  }, [sessionToken]);

  useEffect(() => {
    const code = new URLSearchParams(location.search).get('room')?.toUpperCase();
    if (!sessionToken || !code || roomConfig || !/^[23456789A-HJ-NP-Z]{6}$/.test(code)) return;
    if (privateInviteAttempt.current === code) return;
    privateInviteAttempt.current = code;
    const search = new URLSearchParams(location.search);
    search.delete('room');
    history.replaceState(null, '', `${location.pathname}${search.toString() ? `?${search}` : ''}${location.hash}`);
    setJoiningRoom(true);
    void (async () => {
      try {
        const response = await fetch(`/api/rooms/${code}/join`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${sessionToken}` }, body: '{}' });
        const result = await response.json() as { code?: string; ticket?: string; gameId?: GameId; error?: string };
        if (!response.ok || !result.code || !result.ticket) throw new Error(result.error || t('onlineDisconnected'));
        setJoiningRoom(false);
        setRoomConfig({ code: result.code, ticket: result.ticket, gameId: result.gameId || 'xo' });
        setOverlay(null); setSelected(null); setPage('online');
      } catch (cause) {
        setJoiningRoom(false);
        setNotice(cause instanceof Error ? cause.message : t('onlineDisconnected'));
        window.setTimeout(() => setNotice(''), 3000);
      }
    })();
  }, [sessionToken, roomConfig, t]);

  useEffect(() => {
    const names = ['/admin', '/admin/'];
    if (!names.includes(location.pathname) && location.pathname !== '/agent' && location.pathname !== '/agent/') return;
    const pop = () => setPage('home');
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  useEffect(() => {
    if (page !== 'xo' || xo.turn !== 'O' || xo.winner) return;
    const timer = window.setTimeout(() => setXo((current) => {
      const action = botMove(current, 'hard');
      return action === null ? current : applyXO(current, 'O', action);
    }), 420);
    return () => window.clearTimeout(timer);
  }, [page, xo]);

  useEffect(() => {
    if (page !== 'xo' || !xo.winner || round > 0) return;
    setRound(1);
    const next = ['xo', ...recent.filter((id) => id !== 'xo')].slice(0, 4);
    setRecent(next); localStorage.setItem('direbet.recent', JSON.stringify(next));
    if (xo.winner === 'X') window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success');
  }, [page, xo.winner, recent, round]);

  useEffect(() => {
    if (page === 'xo') window.Telegram?.WebApp?.BackButton?.show();
    else window.Telegram?.WebApp?.BackButton?.hide();
    const back = () => leaveGame();
    window.Telegram?.WebApp?.BackButton?.onClick(back);
    return () => window.Telegram?.WebApp?.BackButton?.offClick(back);
  }, [page]);


  const filteredGames = useMemo(() => PUBLIC_GAMES.filter((game) => {
    return category === 'all' || game.category === category;
  }), [category]);
  const gridGames = filteredGames.filter((game) => game.availability !== 'unavailable');
  const soonGames = filteredGames.filter((game) => game.availability === 'unavailable');
  const recentGame = useMemo(() => PUBLIC_GAMES.find((game) => game.id === recent[0]) ?? null, [recent]);

  const openXo = () => {
    setSelected(null); setXo(initXO()); setRound(0); setPage('xo');
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light');
  };
  const openPractice = (game: GameId) => {
    if (PUBLIC_GAMES.find((item) => item.id === game)?.availability !== 'playable') return;
    setSelected(null); setPage(game);
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light');
  };
  const leaveGame = () => { setPage('home'); setRound(0); setRoomConfig(null); };
  const selectGame = (game: Game) => {
    if (game.id === 'ethiopian-41') return;
    if (game.availability !== 'playable') { setSelected(game); return; }
    setSelected(null);
    setLobbyGameId(game.id);
    setPage('lobby');
  };
  const closeProfile = () => setProfileOpen(false);
  const openLudoLobby = () => {
    setSelected(null); setLobbyGameId('ludo'); setPage('lobby');
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light');
  };
  const replayGame = (game: Game) => {
    if (game.id === 'xo') { openXo(); return; }
    if (game.availability === 'playable') { openPractice(game.id as GameId); return; }
    selectGame(game);
  };
  const quickMove = (index: number) => {
    if (xo.turn !== 'X' || xo.winner || xo.board[index]) return;
    setXo((current) => applyXO(current, 'X', index));
  };
  const updateLanguage = (value: Language) => {
    setLanguage(value); setOverlay(null);
    if (sessionToken) fetch('/api/me', { headers: { Authorization: `Bearer ${sessionToken}` } }).catch(() => undefined);
  };
  const retryTelegramAuthentication = () => { clearAuth(); setTelegramAuthError(false); setTelegramAuthAttempt((attempt) => attempt + 1); };
  const setEffectPreference = () => {
    const value = !reduceEffects; setReduceEffects(value); localStorage.setItem('direbet.reduceEffects', String(value));
  };
  const showUnavailable = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(''), 3000); };
  const enterOnlineRoom = useCallback((room: RoomConfig) => { setJoiningRoom(false); setRoomConfig(room); setOverlay(null); setSelected(null); setPage('online'); }, []);
  const exitOnlineRoom = useCallback(() => {
    privateInviteAttempt.current = '';
    setRoomConfig(null);
    nav('home');
  }, []);
  const nav = (next: Page) => { setPage(next); setOverlay(null); setSelected(null); if (next !== 'online') setRoomConfig(null); };
  const signInWithWebLogin = async (event: FormEvent) => {
    event.preventDefault(); setLoginMessage('');
    if (!/^\d{8}$/.test(loginPin)) { setLoginMessage('Enter your 8-digit PIN.'); return; }
    try {
      const response = await fetch('/api/auth/password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: loginUsername, password: loginPin }) });
      const data = await response.json() as { token?: string; refreshToken?: string; expiresIn?: number; user?: { displayName?: string; avatarUrl?: string | null }; error?: string };
      if (!response.ok || !data.token) throw new Error(data.error || 'Could not sign in.');
      storeAuth(data);
      setSessionToken(data.token); setDisplayName(data.user?.displayName || loginUsername); setAccountAvatarUrl(data.user?.avatarUrl || null); setLoginPin(''); setPage('home');
      const nextRoute = new URLSearchParams(location.search).get('next');
      history.replaceState(null, '', nextRoute === '/agent' || nextRoute === '/admin' ? nextRoute : location.pathname);
    } catch (cause) { setLoginMessage(cause instanceof Error ? cause.message : 'Could not sign in.'); }
  };
  const saveWebLogin = async (event: FormEvent) => {
    event.preventDefault(); setAccountMessage('');
    if (!sessionToken) { setAccountMessage('Open DIRE BET in Telegram to register.'); return; }
    if (!/^\d{8}$/.test(accountPin)) { setAccountMessage('Choose an 8-digit PIN for web sign-in.'); return; }
    try {
      const response = await fetch('/api/account/web-login', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${sessionToken}` }, body: JSON.stringify({ username: accountUsername, password: accountPin }) });
      const data = await response.json() as { username?: string; error?: string };
      if (!response.ok) throw new Error(data.error || 'Could not save web login.');
      setAccount({ webUsername: data.username || accountUsername, phoneShared: Boolean(account?.phoneShared) });
      setAccountUsername(data.username || accountUsername); setAccountPin('');
      setAccountMessage('Web login saved. You can now sign in from a browser.');
    } catch (cause) { setAccountMessage(cause instanceof Error ? cause.message : 'Could not save web login.'); }
  };
  const requestPhoneContact = () => {
    const webApp = window.Telegram?.WebApp;
    if (!webApp?.requestContact) { setAccountMessage('Open the DIRE BET bot in Telegram and tap Share contact.'); return; }
    setAccountMessage('Telegram will ask whether to share your contact with the bot.');
    webApp.requestContact((shared) => setAccountMessage(shared ? 'Contact sent to the bot. Refresh the status here in a moment.' : 'Contact was not shared. You can try again when ready.'));
  };
  const refreshAccount = async () => {
    if (!sessionToken) return;
    setAccountMessage('Checking your account…');
    try {
      const response = await fetch('/api/me', { headers: { Authorization: `Bearer ${sessionToken}` } });
      const data = await response.json() as { user?: { displayName: string; webUsername: string | null; phoneShared: boolean; avatarUrl?: string | null }; error?: string };
      if (!response.ok || !data.user) throw new Error(data.error || 'Could not check account status.');
      setAccount({ webUsername: data.user.webUsername, phoneShared: data.user.phoneShared, avatarUrl: data.user.avatarUrl });
      if (data.user.avatarUrl) setAccountAvatarUrl(data.user.avatarUrl);
      setDisplayName(data.user.displayName || 'Player');
      if (data.user.webUsername) setAccountUsername(data.user.webUsername);
      setAccountMessage(data.user.phoneShared ? 'Contact linked to your Telegram account.' : 'The bot has not received your contact yet.');
    } catch (cause) { setAccountMessage(cause instanceof Error ? cause.message : 'Could not check account status.'); }
  };
  const signOutWeb = async () => {
    const refreshToken = readRefreshToken();
    clearAuth(true);
    setSessionToken(null); setAccount(null); setAccountAvatarUrl(null); setDisplayName('Guest'); setPage('home'); setAccountMessage('');
    if (telegramMiniApp) setTelegramAuthError(true);
    if (refreshToken) {
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken }) }).catch(() => undefined);
    }
  };

  if (location.pathname.startsWith('/admin')) return <Suspense fallback={<div className="route-loading">Loading…</div>}><AdminApp sessionToken={sessionToken} t={t} /></Suspense>;
  if (location.pathname.startsWith('/agent')) return <Suspense fallback={<div className="route-loading">Loading…</div>}><AgentApp token={sessionToken} /></Suspense>;

  const telegramPhoto = window.Telegram?.WebApp?.initDataUnsafe?.user?.photo_url;
  const resolvedAvatarSrc = accountAvatarUrl || account?.avatarUrl || telegramPhoto || null;
  const resolvedAvatarFallbackSrc = resolvedAvatarSrc === telegramPhoto ? null : telegramPhoto || null;
  const avatarInitial = (displayName.trim()[0] || 'P').toUpperCase();
  const accountStatus = sessionToken
    ? account ? (account.phoneShared ? t('contactLinked') : t('contactNotLinked')) : t('onlineConnecting')
    : t('guestPlayer');

  return <main className={`player-shell${page === 'home' ? ' home-shell' : ''}`}>
    {page === 'home' && <header className="home-topbar">
      <a className="home-wordmark" href="/" onClick={(event) => { event.preventDefault(); nav('home'); }} aria-label="DIRE BET home">
        <span>DIRE BET</span>
        <svg className="home-wordmark-star" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M6 .6c.28 2.9 2.5 5.12 5.4 5.4-2.9.28-5.12 2.5-5.4 5.4-.28-2.9-2.5-5.12-5.4-5.4C3.5 5.72 5.72 3.5 6 .6Z" fill="currentColor"/></svg>
      </a>
      <div className="home-topbar-actions">
        <button type="button" className="home-lang-chip" onClick={() => setOverlay('language')} aria-label={t('language')}>
          <span>{t(languageCodeKeys[language])}</span>
          <Icon name="chevronDown" size={14}/>
        </button>
        <WalletBalancePill
          variant="home"
          token={sessionToken}
          pending={telegramAuthPending}
          walletLabel={t('wallet')}
          depositLabel={t('deposit')}
          onOpen={() => nav('wallet')}
          onAdd={() => { setWalletInitialView('deposit'); nav('wallet'); }}
        />
        <button type="button" className="home-bell" onClick={() => setOverlay('notifications')} aria-label={t('notifications')}>
          <Icon name="bell" size={20}/>
          {hasRoomAlerts && <span className="home-bell-dot" aria-hidden="true"/>}
        </button>
      </div>
    </header>}

    {page !== 'home' && <header className="topbar">
      <div className="topbar-brand">
        <a className="wordmark" href="/" onClick={(e) => { e.preventDefault(); nav('home'); }} aria-label="DIRE BET home"><span>DIRE</span><b>BET</b><i>✦</i></a>
        <WalletBalancePill token={sessionToken} pending={telegramAuthPending} onOpen={() => nav('wallet')} />
      </div>
      <div className="top-actions">
        <button className="icon-button language-trigger" onClick={() => setOverlay('language')} aria-label={t('language')}><Icon name="globe" size={17}/><span>{languageCodes[language]}</span></button>
        <button className="icon-button bell-button" onClick={() => setOverlay('notifications')} aria-label={t('notifications')}><Icon name="bell" size={18}/><span className="notification-dot" /></button>
        <button className="icon-button menu-trigger" onClick={() => setOverlay('menu')} aria-label={t('menu')}><Icon name="menu" size={21}/></button>
      </div>
    </header>}

    {page === 'home' && <section className="screen home-screen">
      {telegramMiniApp && !sessionToken && <div className="telegram-auth-status dash-auth-status" role="status"><span>{telegramAuthPending ? t('onlineConnecting') : t('telegramAuthFailed')}</span>{!telegramAuthPending && <button type="button" onClick={retryTelegramAuthentication}>{t('retryTelegramAuth')}</button>}</div>}

      <article className="home-poster">
        <img className="home-poster-img" src="/promotions/dash-ludo.webp" alt="" width={1500} height={600} loading="eager" decoding="async"/>
        <div className="home-poster-copy">
          <span className="home-poster-kicker">LUDO</span>
          <h2 className="home-poster-title"><span>{t('homeLudoLine1')}</span><span>{t('homeLudoLine2')}</span></h2>
          <button type="button" className="home-poster-cta" onClick={openLudoLobby}>{t('promoLudoCta')}<Icon name="chevron" size={14}/></button>
        </div>
      </article>

      <PublicContent kind="banner" t={t} />

      <div className="home-section-head" id="choose-game">
        <div><span className="home-eyebrow">{t('tagline')}</span><h2>{t('chooseGame')}</h2></div>
        <button type="button" className="home-link" onClick={() => setOverlay('menu')}>{t('seeAll')}</button>
      </div>
      <div className="home-game-grid">
        {gridGames.map((game) => <button key={game.id} type="button" className="home-game-tile" onClick={() => selectGame(game)} aria-label={`${game.title}, ${t(gameCategoryKeys[game.category])}, ${playerCounts[game.id] || 0} ${t('livePlayers')}`}>
          <img className="home-game-poster" src={posterSrc(game.id)} alt="" loading="lazy" decoding="async"/>
          <span className="home-game-copy"><strong>{game.title}</strong><small>{t(gameCategoryKeys[game.category])}</small><span className="home-game-live"><i aria-hidden="true"/>{playerCounts[game.id] || 0} {t('livePlayers')}</span></span>
        </button>)}
      </div>
      <ReferralCard token={sessionToken} t={t} />
      <PublicContent kind="news" t={t} />
      {soonGames.length > 0 && <div className="home-soon-list">
        {soonGames.map((game) => <div key={game.id} className="home-soon-row" aria-disabled="true">
          <span>{t('gameEthiopian41')}</span><span>{t('comingSoon')}</span>
        </div>)}
      </div>}

      {recentGame && <section className="home-recent">
        <div className="home-section-head">
          <div><span className="home-eyebrow">{t('tagline')}</span><h2>{t('recentlyPlayed')}</h2></div>
          <button type="button" className="home-link" onClick={() => nav('matches')}>{t('seeAll')}</button>
        </div>
        <div className="home-recent-row">
          <img className="home-recent-poster" src={posterSrc(recentGame.id)} alt="" loading="lazy" decoding="async"/>
          <span className="home-game-copy"><strong>{recentGame.title}</strong><small>{t(gameCategoryKeys[recentGame.category])}</small></span>
          <button type="button" className="home-recent-play" onClick={() => replayGame(recentGame)}>{t('homePlayAgain')}</button>
        </div>
      </section>}
    </section>}

    {page === 'xo' && <section className="screen game-screen">
      <button className="back-button" onClick={leaveGame}><Icon name="back" size={19}/>{t('exitGame')}</button>
      <div className="game-title-row"><div><span className="eyebrow">{t('freePractice')}</span><h1>XO</h1></div><span className="bot-pill"><span className="bot-dot"/>{t('bot')}</span></div>
      <div className="player-pair"><div className="player-badge active-player"><span className="player-avatar"><PlayerAvatar src={resolvedAvatarSrc} fallbackSrc={resolvedAvatarFallbackSrc} fallback={avatarInitial} /></span><span><strong>{t('you')}</strong><small>X · {xo.turn === 'X' && !xo.winner ? t('yourTurn') : ' '}</small></span></div><span className="versus">VS</span><div className={`player-badge ${xo.turn === 'O' ? 'active-player' : ''}`}><span className="bot-avatar">✦</span><span><strong>{t('bot')}</strong><small>O · {xo.turn === 'O' && !xo.winner ? t('botTurn') : ' '}</small></span></div></div>
      <div className="xo-board" role="grid" aria-label="XO">
        {xo.board.map((cell, index) => <button key={index} role="gridcell" className={`xo-cell ${cell ? `mark-${cell.toLowerCase()}` : ''} ${xo.winner && cell === xo.winner ? 'winning-cell' : ''}`} disabled={Boolean(cell) || Boolean(xo.winner) || xo.turn !== 'X'} onClick={() => quickMove(index)} aria-label={`XO ${index + 1}${cell ? ` ${cell}` : ''}`}>{cell === 'X' ? <span className="x-mark">×</span> : cell === 'O' ? <span className="o-mark">○</span> : ''}</button>)}
      </div>
      <div className={`game-status ${xo.winner ? 'status-result' : ''}`} aria-live="polite">{xo.winner === 'X' ? t('youWin') : xo.winner === 'O' ? t('botWins') : xo.winner === 'draw' ? t('draw') : xo.turn === 'X' ? t('yourTurn') : t('botTurn')}</div>
      {xo.winner && <div className="game-actions"><button className="primary-button wide" onClick={openXo}>{t('playAgain')}<span>↻</span></button><button className="secondary-button" onClick={leaveGame}>{t('home')}</button></div>}
    </section>}

    {page === 'ludo' && <LudoPractice t={t} onExit={() => { setLudoTutorial(false); leaveGame(); }} reduceEffects={reduceEffects} tutorialMode={ludoTutorial} onBackToLobby={ludoTutorial ? () => { setLudoTutorial(false); setLobbyGameId('ludo'); setPage('lobby'); } : undefined} />}
    {page === 'checkers' && <CheckersPractice t={t} onExit={leaveGame} reduceEffects={reduceEffects} />}
    {page === 'poker' && <PokerPractice t={t} onExit={leaveGame} reduceEffects={reduceEffects} />}

    {page === 'matches' && <OnlineMatches t={t} token={sessionToken} onRoom={enterOnlineRoom} onJoiningChange={setJoiningRoom} onNotice={showUnavailable} />}
    {page === 'lobby' && <PublicRoomLobby gameId={lobbyGameId} token={sessionToken} t={t} displayName={displayName} avatarUrl={resolvedAvatarSrc || resolvedAvatarFallbackSrc} alertPrefs={roomAlertPrefs} onSaveAlertPrefs={saveRoomAlertPrefs} onRoomsSnapshot={processLudoRoomsForAlerts} onRoom={enterOnlineRoom} onPractice={() => { if (lobbyGameId === 'xo') { openXo(); return; } if (lobbyGameId === 'ludo') setLudoTutorial(true); openPractice(lobbyGameId); }} onExit={() => nav('home')} onJoiningChange={setJoiningRoom} onNotice={showUnavailable} />}
    {page === 'online' && roomConfig && <OnlineRoom room={roomConfig} t={t} token={sessionToken} onExit={exitOnlineRoom} />}
    {page === 'rank' && <section className="screen rank-screen">
      <span className="eyebrow">{t('tagline')}</span><h1>{t('rankTitle')}</h1>
      <ReferralCard token={sessionToken} t={t} />
      <PublicContent kind="notice" t={t} />
      <PublicContent kind="prize" t={t} />
      <div className="rank-empty"><Icon name="rank" size={34}/><h2>{t('rankTitle')}</h2><p>{t('rankEmpty')}</p><button type="button" className="secondary-button" onClick={() => nav('home')}>{t('home')}</button></div>
    </section>}
    {page === 'wallet' && <WalletApp t={t} token={sessionToken} initialView={walletInitialView} onInitialViewConsumed={() => setWalletInitialView(undefined)} onSupport={() => setOverlay('support')} />}
    {page === 'menu' && <MenuScreen t={t} language={language} onLanguage={() => setOverlay('language')} onTerms={() => setOverlay('terms')} onPrivacy={() => setOverlay('privacy')} onSupport={() => setOverlay('support')} onEffect={setEffectPreference} reduceEffects={reduceEffects} displayName={displayName} avatarSrc={resolvedAvatarSrc} avatarFallbackSrc={resolvedAvatarFallbackSrc} account={account} authenticated={Boolean(sessionToken)} onAccount={() => nav('account')} />}
    {page === 'account' && <AccountScreen t={t} displayName={displayName} authenticated={Boolean(sessionToken)} authPending={telegramAuthPending} account={account} username={accountUsername} pin={accountPin} message={accountMessage} setUsername={setAccountUsername} setPin={setAccountPin} onSave={saveWebLogin} onShareContact={requestPhoneContact} onRefresh={() => void refreshAccount()} onLogin={() => nav('login')} onSignOut={signOutWeb} onBack={() => nav('menu')} />}
    {page === 'login' && <WebLoginScreen t={t} username={loginUsername} pin={loginPin} message={loginMessage} setUsername={setLoginUsername} setPin={setLoginPin} onSubmit={signInWithWebLogin} onBack={() => nav('home')} />}

      {page !== 'home' && page !== 'xo' && page !== 'wallet' && page !== 'account' && page !== 'login' && <button className="support-float" aria-label={t('support')} onClick={() => setOverlay('support')}><Icon name="question" size={21}/></button>}
    {page !== 'account' && page !== 'login' && <nav className="bottom-nav" aria-label={t('menu')}>
      {(['home','matches','wallet','rank','menu'] as Page[]).map((item) => <button key={item} className={`${page === item ? 'active' : ''} ${item === 'wallet' ? 'wallet-nav-item' : ''}`} onClick={() => nav(item)} aria-label={t(item as TranslationKey)} aria-current={page === item ? 'page' : undefined}><Icon name={item === 'menu' ? 'menu' : item} size={20}/><span>{t(item as TranslationKey)}</span></button>)}
    </nav>}

    {selected && <GameSheet game={selected} t={t} onClose={() => setSelected(null)} onRules={() => { setSelected(null); setOverlay('rules'); }} onPlay={() => selected.id === 'xo' ? openXo() : openPractice(selected.id as GameId)} />}
    {overlay && <OverlaySheet overlay={overlay} t={t} language={language} displayName={displayName} avatarSrc={resolvedAvatarSrc} avatarFallbackSrc={resolvedAvatarFallbackSrc} authenticated={Boolean(sessionToken)} phoneShared={account?.phoneShared ?? null} onLanguage={updateLanguage} onClose={() => setOverlay(null)} onNavigate={nav} onNotice={showUnavailable} />}
    {onboarding && <Onboarding step={onboardingStep} setStep={setOnboardingStep} language={language} setLanguage={setLanguage} t={t} onFinish={() => { localStorage.setItem('direbet.onboarded','true'); setOnboarding(false); }} />}
    {activeRoomAlert && !isPlayingGame && (
      <div className="room-alert-toast" role="status" aria-live="polite">
        <span className="room-alert-icon" aria-hidden="true">🔔</span>
        <span className="room-alert-copy">
          {activeRoomAlert.kind === 'many'
            ? t('notifManyRoomsToast')
            : t('notifNewRoomToast')
                .replace('{code}', activeRoomAlert.code || '')
                .replace('{amount}', !activeRoomAlert.entryCredits ? t('marketFree') : `${activeRoomAlert.entryCredits} ${t('etb')}`)}
        </span>
        <button
          type="button"
          className="room-alert-play-btn"
          onClick={() => {
            setActiveRoomAlert(null);
            setLobbyGameId('ludo');
            nav('lobby');
          }}
        >
          {t('notifPlayBtn')}
        </button>
        <button type="button" className="room-alert-close" aria-label={t('close')} onClick={() => setActiveRoomAlert(null)}>×</button>
      </div>
    )}
    {joiningRoom && <DireBetLoading label={t('onlineConnecting')} />}
    {notice && <div role="status" className="toast">{notice}</div>}
  </main>;
}

function WebLoginScreen({ t, username, pin, message, setUsername, setPin, onSubmit, onBack }: { t:(key:TranslationKey)=>string; username:string; pin:string; message:string; setUsername:(value:string)=>void; setPin:(value:string)=>void; onSubmit:(event:FormEvent)=>void; onBack:()=>void }) {
  return <section className="screen auth-screen"><button className="back-button" onClick={onBack}><Icon name="back" size={19}/>{t('home')}</button><span className="eyebrow">DIRE BET</span><h1>{t('webLogin')}</h1><p className="auth-intro">{t('webLoginIntro')}</p><form className="auth-form" onSubmit={onSubmit}><label>{t('username')}<input autoComplete="username" minLength={3} maxLength={24} pattern="[A-Za-z][A-Za-z0-9_]{2,23}" required value={username} onChange={(event) => setUsername(event.target.value)} /></label><label>{t('eightDigitPin')}<input autoComplete="current-password" type="password" inputMode="numeric" pattern="[0-9]{8}" minLength={8} maxLength={8} required value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))} /></label>{message && <p className="auth-message" role="alert">{message}</p>}<button className="primary-button wide" type="submit">{t('signIn')}<span>→</span></button></form><p className="auth-footnote">{t('needTelegramAccount')} <a href="https://t.me/Dire_Bet_bot" target="_blank" rel="noreferrer">{t('openTelegram')}</a></p></section>;
}

function AccountScreen({ t, displayName, authenticated, authPending, account, username, pin, message, setUsername, setPin, onSave, onShareContact, onRefresh, onLogin, onSignOut, onBack }: { t:(key:TranslationKey)=>string; displayName:string; authenticated:boolean; authPending:boolean; account:{webUsername:string|null;phoneShared:boolean}|null; username:string; pin:string; message:string; setUsername:(value:string)=>void; setPin:(value:string)=>void; onSave:(event:FormEvent)=>void; onShareContact:()=>void; onRefresh:()=>void; onLogin:()=>void; onSignOut:()=>void; onBack:()=>void }) {
  return <section className="screen auth-screen account-screen"><button className="back-button" onClick={onBack}><Icon name="back" size={19}/>{t('menuTitle')}</button><span className="eyebrow">DIRE BET</span><h1>{t('account')}</h1>{authenticated ? <><p className="auth-intro">{t('telegramAccount')} <strong>{displayName}</strong>. {t('webLoginOptional')}</p><div className="account-contact"><div><strong>{t('contactSharing')}</strong><span>{account?.phoneShared ? t('contactLinked') : account ? t('contactNotLinked') : t('onlineConnecting')}</span></div><div className="account-actions">{account && !account.phoneShared && <button className="secondary-button" type="button" onClick={onShareContact}>{t('shareContact')}</button>}<button className="text-button" type="button" onClick={onRefresh}>{t('refreshStatus')}</button></div></div><p className="auth-footnote">{t('contactPrivacy')}</p>{account?.phoneShared ? <form className="auth-form" onSubmit={onSave}><label>{t('username')}<input autoComplete="username" minLength={3} maxLength={24} pattern="[A-Za-z][A-Za-z0-9_]{2,23}" required value={username} onChange={(event) => setUsername(event.target.value)} /></label><label>{t('eightDigitPin')}<input autoComplete="new-password" type="password" inputMode="numeric" pattern="[0-9]{8}" minLength={8} maxLength={8} required value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))} /></label><small className="auth-footnote">{t('pinTip')}</small>{message && <p className="auth-message" role="status">{message}</p>}<button className="primary-button wide" type="submit">{account.webUsername ? t('updateWebLogin') : t('saveWebLogin')}<span>→</span></button></form> : account ? <div className="account-prompt"><p>{t('contactNeeded')}</p><a className="secondary-button" href="https://t.me/Dire_Bet_bot" target="_blank" rel="noreferrer">{t('openTelegram')}</a>{message && <p className="auth-message" role="status">{message}</p>}</div> : <p className="auth-message" role="status">{t('onlineConnecting')}</p>}<button className="text-button account-signout" type="button" onClick={onSignOut}>{t('signOut')}</button></> : authPending ? <p className="auth-message" role="status">{t('onlineConnecting')}</p> : <><p className="auth-intro">{t('accountNeedsTelegram')}</p><a className="primary-button wide auth-telegram-link" href="https://t.me/Dire_Bet_bot" target="_blank" rel="noreferrer">{t('openTelegram')}<span>↗</span></a><button className="text-button" onClick={onLogin}>{t('webLogin')}</button>{message && <p className="auth-message" role="status">{message}</p>}</>}</section>;
}

function MenuScreen({ t, language, onLanguage, onTerms, onPrivacy, onSupport, onEffect, reduceEffects, displayName, avatarSrc, avatarFallbackSrc, account, authenticated, onAccount }: { t:(key:TranslationKey)=>string; language:Language; onLanguage:()=>void; onTerms:()=>void; onPrivacy:()=>void; onSupport:()=>void; onEffect:()=>void; reduceEffects:boolean; displayName:string; avatarSrc?:string|null; avatarFallbackSrc?:string|null; account:Account|null; authenticated:boolean; onAccount:()=>void }) {
  return <section className="screen menu-screen"><span className="eyebrow">DIRE BET</span><h1>{t('menuTitle')}</h1><div className="profile-card"><div className="profile-avatar"><PlayerAvatar src={avatarSrc} fallbackSrc={avatarFallbackSrc} fallback={(displayName.trim()[0] || 'P').toUpperCase()} /></div><div><strong>{displayName}</strong><span>{authenticated ? account ? account.phoneShared ? t('contactLinked') : t('contactNotLinked') : t('onlineConnecting') : t('guestTitle')}</span></div></div><div className="menu-group"><button onClick={onAccount}><span className="menu-icon"><Icon name="person"/></span><span><strong>{t('account')}</strong><small>{t('webLogin')}</small></span><Icon name="chevron"/></button></div><div className="menu-group"><button onClick={onLanguage}><span className="menu-icon"><Icon name="globe"/></span><span><strong>{t('language')}</strong><small>{languageNames[language]}</small></span><Icon name="chevron"/></button><button onClick={onEffect} aria-pressed={reduceEffects}><span className="menu-icon">◌</span><span><strong>{t('reduceEffects')}</strong><small>{t('settings')}</small></span><span className={`toggle ${reduceEffects ? 'on' : ''}`} /></button><button onClick={onSupport}><span className="menu-icon"><Icon name="question"/></span><span><strong>{t('support')}</strong><small>{t('comingSoon')}</small></span><Icon name="chevron"/></button></div><div className="menu-group"><button onClick={onTerms}><span className="menu-icon">§</span><span><strong>{t('terms')}</strong><small>{t('legalNote')}</small></span><Icon name="chevron"/></button><button onClick={onPrivacy}><span className="menu-icon">◈</span><span><strong>{t('privacy')}</strong><small>{t('legalNote')}</small></span><Icon name="chevron"/></button></div><div className="version">DIRE BET · FREE PLAY</div></section>;
}

function GameSheet({ game, t, onClose, onRules, onPlay }: { game:Game; t:(key:TranslationKey)=>string; onClose:()=>void; onRules:()=>void; onPlay:()=>void }) {
  const description = game.availability === 'playable' ? t('freePractice') : t(game.availability === 'unavailable' ? 'unavailable' : 'comingSoon');
  return <div className="scrim" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}><section className="bottom-sheet game-sheet" role="dialog" aria-modal="true" aria-labelledby="game-sheet-title"><div className="sheet-handle"/><button className="sheet-close" onClick={onClose} aria-label={t('close')}><Icon name="close"/></button><GameArt id={game.id}/><span className="eyebrow">{game.availability === 'playable' ? t('freePractice') : t('comingSoon')}</span><h2 id="game-sheet-title">{game.title}</h2><p>{description}</p>{game.id === 'xo' && <button className="rules-link" onClick={onRules}><Icon name="question" size={17}/>{t('howToPlay')}<Icon name="chevron" size={16}/></button>}{game.availability === 'playable' ? <button className="primary-button wide" onClick={onPlay}>{t('playNow')}<span>↗</span></button> : <button className="secondary-button wide" disabled>{t('comingSoon')}</button>}</section></div>;
}

function OverlaySheet({ overlay, t, language, displayName, avatarSrc, avatarFallbackSrc, authenticated, phoneShared, onLanguage, onClose, onNavigate, onNotice }: { overlay:Exclude<Overlay,null>; t:(key:TranslationKey)=>string; language:Language; displayName:string; avatarSrc?:string|null; avatarFallbackSrc?:string|null; authenticated:boolean; phoneShared:boolean|null; onLanguage:(language:Language)=>void; onClose:()=>void; onNavigate:(page:Page)=>void; onNotice:(message:string)=>void }) {
  if (overlay === 'language') return <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><section className="bottom-sheet language-sheet" role="dialog" aria-modal="true" aria-labelledby="language-title"><div className="sheet-handle"/><button className="sheet-close" onClick={onClose} aria-label={t('close')}><Icon name="close"/></button><span className="eyebrow">DIRE BET</span><h2 id="language-title">{t('selectLanguage')}</h2>{(['am','en','so','om'] as Language[]).map((lang) => <button key={lang} className={`language-option ${language === lang ? 'chosen' : ''}`} onClick={() => onLanguage(lang)}><span className="language-code">{languageCodes[lang]}</span><strong>{languageNames[lang]}</strong>{language === lang && <span className="check-mark">✓</span>}</button>)}</section></div>;
  if (overlay === 'menu') return <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><aside className="drawer" role="dialog" aria-modal="true"><div className="drawer-head"><a className="wordmark" href="/" onClick={(e) => e.preventDefault()}><span>DIRE</span><b>BET</b><i>✦</i></a><button className="icon-button" onClick={onClose} aria-label={t('close')}><Icon name="close"/></button></div><div className="profile-card"><div className="profile-avatar"><PlayerAvatar src={avatarSrc} fallbackSrc={avatarFallbackSrc} fallback={(displayName.trim()[0] || 'P').toUpperCase()} /></div><div><strong>{displayName}</strong><span>{authenticated ? phoneShared ? t('contactLinked') : phoneShared === false ? t('contactNotLinked') : t('onlineConnecting') : t('guestTitle')}</span></div></div>{(['wallet','matches','rank'] as Page[]).map((page) => <button key={page} className={`drawer-row ${page === 'wallet' ? 'wallet-drawer-row' : ''}`} onClick={() => onNavigate(page)}><Icon name={page}/><span>{t(page as TranslationKey)}</span><Icon name="chevron" size={17}/></button>)}<button className="drawer-row" onClick={() => { onClose(); onNotice(t('support')); }}><Icon name="question"/><span>{t('support')}</span><Icon name="chevron" size={17}/></button><button className="drawer-row" onClick={() => { onClose(); onNavigate('menu'); }}><Icon name="globe"/><span>{t('language')}</span><span className="drawer-current">{languageNames[language]}</span></button><div className="drawer-footer">DIRE BET · FREE PLAY</div></aside></div>;
  const isLegal = overlay === 'terms' || overlay === 'privacy';
  const title = overlay === 'support' ? t('support') : overlay === 'notifications' ? t('matches') : overlay === 'terms' ? t('terms') : overlay === 'privacy' ? t('privacy') : t('howToPlay');
  const copy = overlay === 'support' ? t('comingSoon') : overlay === 'notifications' ? t('matchesEmpty') : overlay === 'rules' ? xoRules[language] : t('legalNote');
  return <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><section className="bottom-sheet simple-sheet" role="dialog" aria-modal="true"><div className="sheet-handle"/><button className="sheet-close" onClick={onClose} aria-label={t('close')}><Icon name="close"/></button><span className="eyebrow">{isLegal ? t('legalNote') : 'DIRE BET'}</span><h2>{title}</h2><p>{copy}</p><button className="secondary-button wide" onClick={onClose}>{t('close')}</button></section></div>;
}

function Onboarding({ step, setStep, language, setLanguage, t, onFinish }: { step:number; setStep:(step:number)=>void; language:Language; setLanguage:(language:Language)=>void; t:(key:TranslationKey)=>string; onFinish:()=>void }) {
  const title = t((`onboardingTitle${step + 1}`) as TranslationKey);
  const body = t((`onboardingBody${step + 1}`) as TranslationKey);
  return <div className="scrim onboarding-scrim"><section className="onboarding" role="dialog" aria-modal="true" aria-labelledby="onboarding-title"><button className="skip-button" onClick={onFinish}>{t('skip')}</button><div className="onboarding-art"><span className="onboard-orb"/><span className="onboard-x">×</span><span className="onboard-o">○</span><div className="onboard-die">✦</div></div><div className="onboard-dots"><span className={step === 0 ? 'active' : ''}/><span className={step === 1 ? 'active' : ''}/><span className={step === 2 ? 'active' : ''}/></div><h1 id="onboarding-title">{title}</h1><p>{body}</p>{step === 0 && <div className="onboarding-languages"><span>{t('selectLanguage')}</span>{(['am','en','so','om'] as Language[]).map((lang) => <button key={lang} className={language === lang ? 'chosen' : ''} onClick={() => setLanguage(lang)}>{languageCodes[lang]}</button>)}</div>}<button className="primary-button wide" onClick={() => step < 2 ? setStep(step + 1) : onFinish()}>{step < 2 ? t('continue') : t('startPlaying')}<span>{step < 2 ? '→' : '✦'}</span></button></section></div>;
}

export default App;
