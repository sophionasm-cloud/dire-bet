import { useCallback, useEffect, useState } from 'react';
import type { TranslationKey } from '../i18n';

type AuditEntry = {
  id: string;
  actorType: string;
  actorId: string | null;
  actorTelegramId: number | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
};

type Props = { token: string | null; t: (key: TranslationKey) => string };

export default function ActivityLog({ token, t }: Props) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [limit] = useState(50);
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (nextPage = page) => {
    if (!token) { setError(t('activitySignIn')); setLoading(false); return; }
    setLoading(true); setError('');
    const params = new URLSearchParams({ page: String(nextPage), limit: String(limit) });
    if (action.trim()) params.set('action', action.trim());
    if (actor.trim()) params.set('actor', actor.trim());
    if (from) params.set('from', new Date(`${from}T00:00:00`).toISOString());
    if (to) params.set('to', new Date(`${to}T23:59:59`).toISOString());
    try {
      const response = await fetch(`/api/admin/activity?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      const body = await response.json() as { entries?: AuditEntry[]; total?: number; page?: number; error?: string };
      if (!response.ok) throw new Error(body.error || t('activityLoadFailed'));
      setEntries(body.entries || []);
      setTotal(body.total || 0);
      setPage(body.page || nextPage);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('activityLoadFailed'));
    } finally { setLoading(false); }
  }, [token, page, limit, action, actor, from, to, t]);

  useEffect(() => { void load(1); /* Load the first page when filters change. */ }, [token, action, actor, from, to]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = Math.max(1, Math.ceil(total / limit));

  return <section className="activity-log">
    <form className="activity-filters" onSubmit={(event) => { event.preventDefault(); void load(1); }}>
      <label>{t('activityAction')}<input value={action} onChange={(event) => setAction(event.target.value)} placeholder="DEPOSIT_APPROVED"/></label>
      <label>{t('activityActor')}<input inputMode="numeric" value={actor} onChange={(event) => setActor(event.target.value)} placeholder="123456789"/></label>
      <label>{t('activityFrom')}<input type="date" value={from} onChange={(event) => setFrom(event.target.value)}/></label>
      <label>{t('activityTo')}<input type="date" value={to} onChange={(event) => setTo(event.target.value)}/></label>
      <button className="secondary-button" type="submit" disabled={loading}>{loading ? t('activityLoading') : t('activityFilter')}</button>
    </form>
    {error && <p className="room-admin-error" role="alert">{error}</p>}
    {loading ? <div className="room-admin-state">{t('activityLoading')}</div> : entries.length === 0 ? <div className="room-admin-state">{t('activityEmpty')}</div> : <>
      <div className="activity-list">
        {entries.map((entry) => <article className="activity-card" key={entry.id}>
          <div className="activity-card-head">
            <div><strong>{entry.action.replaceAll('_', ' ')}</strong><small>{new Date(entry.createdAt).toLocaleString()}</small></div>
            <span className="activity-actor">{entry.actorTelegramId ? `TG ${entry.actorTelegramId}` : entry.actorId || t('activitySystem')}{entry.actorRole ? ` · ${entry.actorRole === 'admin' ? t('staffRoleAdmin') : t('staffRoleSubAdmin')}` : ''}</span>
          </div>
          <div className="activity-meta"><span>{entry.entityType}</span>{entry.entityId && <span>{entry.entityId}</span>}</div>
          <div className="activity-changes">
            {entry.before !== null && entry.before !== undefined && <details><summary>{t('activityBefore')}</summary><pre>{JSON.stringify(entry.before, null, 2)}</pre></details>}
            {entry.after !== null && entry.after !== undefined && <details><summary>{t('activityAfter')}</summary><pre>{JSON.stringify(entry.after, null, 2)}</pre></details>}
          </div>
        </article>)}
      </div>
      <div className="activity-pagination">
        <button type="button" className="secondary-button" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>{t('activityPrevious')}</button>
        <span>{t('activityPage').replace('{page}', String(page)).replace('{pages}', String(pages))}</span>
        <button type="button" className="secondary-button" disabled={page >= pages || loading} onClick={() => void load(page + 1)}>{t('activityNext')}</button>
      </div>
    </>}
  </section>;
}
