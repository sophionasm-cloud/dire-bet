import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import type { TranslationKey } from '../i18n';
import { compressImage } from './imageCompression';

export type ContentKind = 'banner' | 'news' | 'prize' | 'notice';
type ContentItem = {
  id: string;
  kind: ContentKind;
  title: string;
  body: string;
  imageMediaId: string | null;
  imageUrl: string | null;
  linkUrl: string | null;
  enabled: boolean;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};
type FormState = {
  id: string | null;
  kind: ContentKind;
  title: string;
  body: string;
  imageMediaId: string | null;
  imageUrl: string | null;
  linkUrl: string;
  enabled: boolean;
  sortOrder: string;
  startsAt: string;
  endsAt: string;
};
type Props = { token: string | null; t: (key: TranslationKey) => string };

const KINDS: ContentKind[] = ['banner', 'news', 'prize', 'notice'];

function kindLabel(kind: ContentKind, t: (key: TranslationKey) => string): string {
  return kind === 'banner' ? t('contentKindBanner') : kind === 'news' ? t('contentKindNews') : kind === 'prize' ? t('contentKindPrize') : t('contentKindNotice');
}

function toLocalInput(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function emptyForm(kind: ContentKind): FormState {
  return { id: null, kind, title: '', body: '', imageMediaId: null, imageUrl: null, linkUrl: '', enabled: true, sortOrder: '0', startsAt: '', endsAt: '' };
}

function formFromItem(item: ContentItem): FormState {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    body: item.body,
    imageMediaId: item.imageMediaId,
    imageUrl: item.imageUrl,
    linkUrl: item.linkUrl || '',
    enabled: item.enabled,
    sortOrder: String(item.sortOrder),
    startsAt: toLocalInput(item.startsAt),
    endsAt: toLocalInput(item.endsAt),
  };
}

function safeLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch { return null; }
}

export default function ContentManagement({ token, t }: Props) {
  const [kind, setKind] = useState<ContentKind>('banner');
  const [items, setItems] = useState<ContentItem[]>([]);
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState('');

  const headers = useCallback((): Record<string, string> => token ? { Authorization: `Bearer ${token}` } : {}, [token]);

  const load = useCallback(async () => {
    if (!token) { setError(t('contentSignIn')); setLoading(false); return; }
    setLoading(true); setError('');
    try {
      const response = await fetch(`/api/admin/content?kind=${kind}&includeDeleted=${includeDeleted ? '1' : '0'}`, { headers: headers() });
      const body = await response.json() as { items?: ContentItem[]; error?: string };
      if (!response.ok) throw new Error(body.error || t('contentLoadFailed'));
      setItems(body.items || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('contentLoadFailed'));
    } finally { setLoading(false); }
  }, [token, kind, includeDeleted, headers, t]);

  useEffect(() => { void load(); }, [load]);

  const counts = useMemo(() => {
    const next: Record<string, number> = {};
    for (const item of items) next[item.kind] = (next[item.kind] || 0) + 1;
    return next;
  }, [items]);

  const payload = (state: FormState) => ({
    kind: state.kind,
    title: state.title.trim(),
    body: state.body.trim(),
    imageMediaId: state.imageMediaId,
    linkUrl: state.linkUrl.trim() || null,
    enabled: state.enabled,
    sortOrder: Number(state.sortOrder) || 0,
    startsAt: fromLocalInput(state.startsAt),
    endsAt: fromLocalInput(state.endsAt),
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!token || !form) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(form.id ? `/api/admin/content/${encodeURIComponent(form.id)}` : '/api/admin/content', {
        method: form.id ? 'PATCH' : 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify(payload(form)),
      });
      const body = await response.json() as { item?: ContentItem; error?: string };
      if (!response.ok || !body.item) throw new Error(body.error || t('contentSaveFailed'));
      setForm(null);
      setNotice(form.id ? t('contentUpdated') : t('contentCreated'));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('contentSaveFailed'));
    } finally { setBusy(false); }
  };

  const toggle = async (item: ContentItem) => {
    if (!token) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/admin/content/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: item.kind, title: item.title, body: item.body, imageMediaId: item.imageMediaId,
          linkUrl: item.linkUrl, enabled: !item.enabled, sortOrder: item.sortOrder,
          startsAt: item.startsAt, endsAt: item.endsAt,
        }),
      });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error || t('contentSaveFailed'));
      setNotice(!item.enabled ? t('contentEnabled') : t('contentDisabled'));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('contentSaveFailed'));
    } finally { setBusy(false); }
  };

  const remove = async (item: ContentItem) => {
    if (!token) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/admin/content/${encodeURIComponent(item.id)}`, { method: 'DELETE', headers: headers() });
      const body = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || t('contentDeleteFailed'));
      setConfirmDelete('');
      setNotice(t('contentDeleted'));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('contentDeleteFailed'));
    } finally { setBusy(false); }
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !token || !form) return;
    setUploading(true); setError('');
    try {
      const compressed = await compressImage(file);
      const response = await fetch('/api/admin/media', {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ contentType: compressed.contentType, data: compressed.dataUrl }),
      });
      const body = await response.json() as { media?: { id: string; url: string }; error?: string };
      if (!response.ok || !body.media) throw new Error(body.error || t('contentUploadFailed'));
      setForm((current) => current ? { ...current, imageMediaId: body.media!.id, imageUrl: body.media!.url } : current);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('contentUploadFailed'));
    } finally { setUploading(false); }
  };

  return <section className="content-management">
    <div className="payment-tab-row" role="tablist" aria-label={t('contentTitle')}>
      {KINDS.map((item) => <button key={item} role="tab" aria-selected={kind === item} className={kind === item ? 'selected' : ''} onClick={() => { setKind(item); setForm(null); setError(''); setNotice(''); setConfirmDelete(''); }}>
        {kindLabel(item, t)}{counts[item] ? <b>{counts[item]}</b> : null}
      </button>)}
    </div>

    <div className="content-toolbar">
      <div><span className="staff-label">{kindLabel(kind, t)}</span><p>{items.length === 0 ? t('contentEmpty') : t('contentCount').replace('{count}', String(items.length))}</p></div>
      <div className="content-toolbar-actions">
        <label className="staff-check"><input type="checkbox" checked={includeDeleted} onChange={(event) => setIncludeDeleted(event.target.checked)}/><span>{t('contentShowDeleted')}</span></label>
        <button type="button" className="primary-button" onClick={() => { setForm(emptyForm(kind)); setError(''); setNotice(''); }}>{t('contentCreate')}</button>
      </div>
    </div>

    {error && <p className="room-admin-error" role="alert">{error}</p>}
    {notice && <p className="room-admin-notice" role="status">{notice}</p>}

    {loading ? <div className="room-admin-state">{t('contentLoading')}</div> : items.length === 0 ? <div className="room-admin-state">{t('contentEmptyCopy')}</div> : <div className="content-list">
      {items.map((item) => {
        const link = safeLink(item.linkUrl);
        const scheduled = item.startsAt && Date.parse(item.startsAt) > Date.now();
        const expired = item.endsAt && Date.parse(item.endsAt) < Date.now();
        return <article className={`content-card${item.deletedAt ? ' deleted' : ''}${item.enabled ? '' : ' disabled'}`} key={item.id}>
          {item.imageUrl && <img className="content-card-image" src={item.imageUrl} alt="" loading="lazy" decoding="async"/>}
          <div className="content-card-body">
            <div className="content-card-head">
              <div><strong>{item.title}</strong><small>#{item.sortOrder} · {new Date(item.createdAt).toLocaleString()}</small></div>
              <div className="content-badges">
                {item.deletedAt && <span className="content-badge bad">{t('contentDeletedBadge')}</span>}
                {!item.deletedAt && <span className={`content-badge ${item.enabled ? 'good' : 'neutral'}`}>{item.enabled ? t('contentEnabledBadge') : t('contentDisabledBadge')}</span>}
                {scheduled && <span className="content-badge warn">{t('contentScheduled')}</span>}
                {expired && <span className="content-badge neutral">{t('contentExpired')}</span>}
              </div>
            </div>
            {item.body && <p className="content-card-text">{item.body}</p>}
            {link && <a className="content-card-link" href={link} target="_blank" rel="noreferrer">{link}</a>}
            {(item.startsAt || item.endsAt) && <small className="content-card-dates">{item.startsAt ? `${t('contentStarts')} ${new Date(item.startsAt).toLocaleString()}` : ''}{item.startsAt && item.endsAt ? ' · ' : ''}{item.endsAt ? `${t('contentEnds')} ${new Date(item.endsAt).toLocaleString()}` : ''}</small>}
            {!item.deletedAt && <div className="content-card-actions">
              <button type="button" className="secondary-button" onClick={() => { setForm(formFromItem(item)); setError(''); setNotice(''); }}>{t('contentEdit')}</button>
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void toggle(item)}>{item.enabled ? t('contentDisable') : t('contentEnable')}</button>
              {confirmDelete === item.id
                ? <><button type="button" className="staff-danger-button" disabled={busy} onClick={() => void remove(item)}>{t('contentDeleteConfirm')}</button><button type="button" className="staff-link-button" onClick={() => setConfirmDelete('')}>{t('cancelAction')}</button></>
                : <button type="button" className="staff-link-button" disabled={busy} onClick={() => setConfirmDelete(item.id)}>{t('contentDelete')}</button>}
            </div>}
          </div>
        </article>;
      })}
    </div>}

    {form && <div className="room-detail-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setForm(null); }}>
      <aside className="room-detail-panel content-editor" role="dialog" aria-modal="true" aria-label={form.id ? t('contentEditTitle') : t('contentCreateTitle')}>
        <header><div><span className="staff-label">{kindLabel(form.kind, t)}</span><h3>{form.id ? t('contentEditTitle') : t('contentCreateTitle')}</h3></div><button type="button" className="staff-link-button" onClick={() => setForm(null)} disabled={busy}>{t('close')}</button></header>
        <form className="content-form" onSubmit={(event) => void save(event)}>
          <label>{t('contentFieldTitle')}<input required minLength={2} maxLength={120} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })}/></label>
          <label>{t('contentFieldBody')}<textarea rows={5} maxLength={2000} required={form.kind !== 'banner'} value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })}/></label>
          <label>{t('contentFieldLink')}<input type="url" placeholder="https://t.me/…" value={form.linkUrl} onChange={(event) => setForm({ ...form, linkUrl: event.target.value })}/><small>{t('contentLinkHint')}</small></label>
          <div className="content-form-row">
            <label>{t('contentFieldOrder')}<input type="number" step={1} min={-100000} max={100000} value={form.sortOrder} onChange={(event) => setForm({ ...form, sortOrder: event.target.value })}/></label>
            <label className="staff-check content-enabled-check"><input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })}/><span>{t('contentEnabledBadge')}</span></label>
          </div>
          <div className="content-form-row">
            <label>{t('contentStarts')}<input type="datetime-local" value={form.startsAt} onChange={(event) => setForm({ ...form, startsAt: event.target.value })}/></label>
            <label>{t('contentEnds')}<input type="datetime-local" value={form.endsAt} onChange={(event) => setForm({ ...form, endsAt: event.target.value })}/></label>
          </div>
          <div className="content-image-field">
            <span>{t('contentFieldImage')}</span>
            {form.imageUrl ? <div className="content-image-preview"><img src={form.imageUrl} alt=""/><button type="button" className="staff-link-button" onClick={() => setForm({ ...form, imageMediaId: null, imageUrl: null })}>{t('contentRemoveImage')}</button></div> : <p className="content-image-empty">{t('contentImageHint')}</p>}
            <label className="content-file-button">{uploading ? t('contentUploading') : t('contentChooseImage')}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => void upload(event)} disabled={uploading || busy}/></label>
          </div>
          <div className="content-preview">
            <span className="staff-label">{t('contentPreview')}</span>
            {form.imageUrl && <img src={form.imageUrl} alt=""/>}
            <strong>{form.title || t('contentFieldTitle')}</strong>
            {form.body && <p>{form.body}</p>}
            {form.linkUrl && safeLink(form.linkUrl) && <span>{safeLink(form.linkUrl)}</span>}
          </div>
          {error && <p className="room-admin-error" role="alert">{error}</p>}
          <div className="content-form-actions">
            <button type="submit" className="primary-button" disabled={busy || uploading}>{busy ? t('contentSaving') : t('contentSave')}</button>
            <button type="button" className="secondary-button" onClick={() => setForm(null)} disabled={busy}>{t('cancelAction')}</button>
          </div>
        </form>
      </aside>
    </div>}
  </section>;
}
