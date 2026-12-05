import { useEffect, useState } from 'react';
import { PUBLIC_GAMES } from '@dire-bet/shared';
import type { TranslationKey } from '../i18n';
import AgentManagement from './AgentManagement';
import PaymentManagement from './PaymentManagement';
import RoomManagement from './RoomManagement';
import ContentManagement from './ContentManagement';
import StaffManagement from './StaffManagement';
import ActivityLog from './ActivityLog';

type StaffRole = 'admin' | 'sub_admin';
type Permission = 'payments.review' | 'content.manage';
type Identity = { isSuperAdmin: boolean; role: StaffRole; permissions: Permission[]; name?: string; telegramId?: number };
type Section = 'payments' | 'content' | 'overview' | 'games' | 'rooms' | 'agents' | 'staff' | 'activity';
type Props = { sessionToken: string | null; t: (key: TranslationKey) => string };

const MENU: Array<{ section: Section; key: TranslationKey; adminOnly?: boolean; permission?: Permission }> = [
  { section: 'payments', key: 'adminPayments', permission: 'payments.review' },
  { section: 'content', key: 'adminContent', permission: 'content.manage' },
  { section: 'overview', key: 'adminOverview', adminOnly: true },
  { section: 'games', key: 'adminGames', adminOnly: true },
  { section: 'rooms', key: 'adminRooms', adminOnly: true },
  { section: 'agents', key: 'adminAgents', adminOnly: true },
  { section: 'staff', key: 'adminStaff', adminOnly: true },
  { section: 'activity', key: 'adminActivity', adminOnly: true },
];

export default function AdminApp({ sessionToken, t }: Props) {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [checking, setChecking] = useState(Boolean(sessionToken));
  const [accessMessage, setAccessMessage] = useState(t('adminSignIn'));
  const [moneyActive, setMoneyActive] = useState(false);
  const [section, setSection] = useState<Section>('payments');
  const [needsReview, setNeedsReview] = useState(0);

  useEffect(() => {
    if (!sessionToken) { setChecking(false); setIdentity(null); return; }
    let live = true;
    setChecking(true);
    fetch('/api/admin/identity', { headers: { Authorization: `Bearer ${sessionToken}` } })
      .then(async (response) => {
        const body = await response.json() as Identity & { error?: string };
        if (!response.ok) throw new Error(body.error || t('adminAccessDenied'));
        if (!live) return;
        setIdentity(body);
        setAccessMessage('');
        setSection(body.role === 'admin' || body.permissions.includes('payments.review') ? 'payments' : 'content');
        if (body.role === 'admin') {
          fetch('/api/admin/activation', { headers: { Authorization: `Bearer ${sessionToken}` } })
            .then(async (activationResponse) => {
              const activation = await activationResponse.json() as { active?: boolean };
              if (live) setMoneyActive(activation.active === true);
            })
            .catch(() => undefined);
        }
      })
      .catch((cause) => {
        if (live) {
          setIdentity(null);
          setAccessMessage(cause instanceof Error ? cause.message : t('adminAccessDenied'));
        }
      })
      .finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [sessionToken, t]);

  useEffect(() => {
    if (!sessionToken || !identity?.permissions.includes('payments.review')) { setNeedsReview(0); return; }
    let live = true;
    const refresh = () => {
      fetch('/api/admin/wallet/summary', { headers: { Authorization: `Bearer ${sessionToken}` } })
        .then(async (response) => {
          const body = await response.json() as { needsReviewDeposits?: number; pendingDeposits?: number };
          if (response.ok && live) setNeedsReview(body.needsReviewDeposits ?? body.pendingDeposits ?? 0);
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 20000);
    return () => { live = false; window.clearInterval(timer); };
  }, [sessionToken, identity]);

  if (checking) return <main className="staff-shell"><div className="room-admin-state">{t('adminChecking')}</div></main>;
  if (!identity) return <main className="staff-shell">
    <header className="staff-topbar"><a className="wordmark" href="/"><span>DIRE</span><b>BET</b><i>✦</i></a><span className="staff-mode">{t('adminMode')}</span><a className="staff-back" href="/">{t('adminBack')} ↗</a></header>
    <section className="demo-staff-gate"><span className="staff-label">DIRE BET · STAFF</span><h1>{t('adminAccessTitle')}</h1><p>{accessMessage}</p><div className="staff-callout"><strong>{t('adminProtectedTitle')}</strong><p>{t('adminProtectedCopy')}</p><a className="text-button" href="/?page=login&amp;next=%2Fadmin">{t('adminSignInLink')} ↗</a></div></section>
  </main>;

  const isAdmin = identity.role === 'admin';
  const menu = MENU.filter((item) => isAdmin || (!item.adminOnly && (!item.permission || identity.permissions.includes(item.permission))));
  if (menu.length === 0) return <main className="staff-shell">
    <header className="staff-topbar"><a className="wordmark" href="/"><span>DIRE</span><b>BET</b><i>✦</i></a><span className="staff-mode">{t('adminModeStaff')}</span><a className="staff-back" href="/">{t('adminBack')} ↗</a></header>
    <section className="demo-staff-gate"><span className="staff-label">DIRE BET · STAFF</span><h1>{t('adminAccessTitle')}</h1><p>{t('adminAccessDenied')}</p></section>
  </main>;
  const allowed = menu.some((item) => item.section === section);
  const activeSection = allowed ? section : menu[0].section;
  const current = MENU.find((item) => item.section === activeSection);

  return <main className="staff-shell">
    <header className="staff-topbar"><a className="wordmark" href="/"><span>DIRE</span><b>BET</b><i>✦</i></a><span className="staff-mode">{isAdmin ? t('adminModeOwner') : t('adminModeStaff')}</span><a className="staff-back" href="/">{t('adminBack')} ↗</a></header>
    <div className="staff-layout">
      <aside className="staff-sidebar">
        <span className="staff-label">{isAdmin ? t('adminOwnerDashboard') : t('adminStaffDashboard')}</span>
        {menu.map((item, index) => <button key={item.section} className={activeSection === item.section ? 'selected' : ''} onClick={() => setSection(item.section)}>
          <span className="staff-nav-icon">{String(index + 1).padStart(2, '0')}</span>{t(item.key)}
          {item.section === 'payments' && needsReview > 0 && <b className="staff-nav-badge" aria-label={t('adminNeedsReviewBadge').replace('{count}', String(needsReview))}>{needsReview > 99 ? '99+' : needsReview}</b>}
        </button>)}
        <div className="staff-sidebar-note">{isAdmin ? t('adminSidebarOwner') : t('adminSidebarStaff')}<br/>{t('adminMoneyGate')} {moneyActive ? t('adminMoneyActive') : t('adminMoneyLocked')}</div>
      </aside>
      <section className="staff-content">
        <div className="staff-heading"><div><span className="staff-label">DIRE BET · {isAdmin ? t('adminModeOwner') : t('adminModeStaff')}</span><h1>{current ? t(current.key) : t('adminPayments')}</h1><p>{isAdmin ? t('adminActionsRecorded') : t('adminStaffActionsRecorded')}</p></div><span className="staff-lock">{isAdmin ? t('adminOwnerBadge') : t('adminStaffBadge')}</span></div>
        {activeSection === 'payments' && <PaymentManagement token={sessionToken} t={t} role={identity.role} permissions={identity.permissions} />}
        {activeSection === 'content' && <ContentManagement token={sessionToken} t={t} />}
        {activeSection === 'overview' && isAdmin && <><div className="demo-admin-metrics"><article><span>{t('adminGames')}</span><strong>{PUBLIC_GAMES.filter((game) => game.availability === 'playable').length}</strong><small>{t('adminGamesCopy')}</small></article><article><span>{t('adminMoneyGate')}</span><strong>{moneyActive ? t('adminMoneyActive') : t('adminMoneyLocked')}</strong><small>{moneyActive ? t('adminMoneyActiveCopy') : t('adminMoneyLockedCopy')}</small></article><article><span>{t('adminNeedsReview')}</span><strong>{needsReview}</strong><small>{t('adminNeedsReviewCopy')}</small></article></div><section className="staff-callout"><strong>{moneyActive ? t('adminMoneyOnTitle') : t('adminMoneyOffTitle')}</strong><p>{moneyActive ? t('adminMoneyOnCopy') : t('adminMoneyOffCopy')}</p><a className="secondary-button" href="/?page=wallet">{t('adminOpenWallet')} ↗</a></section></>}
        {activeSection === 'games' && isAdmin && <div className="demo-game-list">{PUBLIC_GAMES.filter((game) => game.availability === 'playable').map((game) => <article key={game.id}><span className={`demo-game-mark ${game.id}`}>{game.id === 'ludo' ? '⚄' : game.id === 'checkers' ? '♛' : '×'}</span><div><strong>{game.title}</strong><small>{t('adminGameCopy')}</small></div><b>{t('adminAvailable')}</b></article>)}</div>}
        {activeSection === 'rooms' && isAdmin && <RoomManagement token={sessionToken}/>}
        {activeSection === 'agents' && isAdmin && <AgentManagement token={sessionToken}/>}
        {activeSection === 'staff' && isAdmin && <StaffManagement token={sessionToken} t={t}/>}
        {activeSection === 'activity' && isAdmin && <ActivityLog token={sessionToken} t={t}/>}
      </section>
    </div>
  </main>;
}
