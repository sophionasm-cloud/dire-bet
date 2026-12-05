import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { TranslationKey } from '../i18n';

type Permission = 'payments.review' | 'content.manage';
const PERMISSIONS: Permission[] = ['payments.review', 'content.manage'];
type StaffMember = {
  id: string;
  telegramId: number;
  role: 'admin' | 'sub_admin';
  permissions: Permission[];
  active: boolean;
  name: string | null;
  linked: boolean;
  owner?: boolean;
  createdAt: string;
  updatedAt: string;
};
type Props = { token: string | null; t: (key: TranslationKey) => string };

function permissionLabel(key: Permission, t: (key: TranslationKey) => string): string {
  return key === 'payments.review' ? t('staffPermissionPayments') : t('staffPermissionContent');
}

export default function StaffManagement({ token, t }: Props) {
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [owner, setOwner] = useState<StaffMember | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [telegramId, setTelegramId] = useState('');
  const [newPermissions, setNewPermissions] = useState<Permission[]>([...PERMISSIONS]);
  const [bonusBirr, setBonusBirr] = useState('20');
  const [confirmRemove, setConfirmRemove] = useState('');

  const headers = useCallback((): Record<string, string> => token ? { Authorization: `Bearer ${token}` } : {}, [token]);

  const load = useCallback(async () => {
    if (!token) { setError(t('staffSignIn')); setLoading(false); return; }
    setLoading(true); setError('');
    try {
      const [staffResponse, bonusResponse] = await Promise.all([
        fetch('/api/admin/staff', { headers: headers() }),
        fetch('/api/admin/referral-settings', { headers: headers() }),
      ]);
      const staffBody = await staffResponse.json() as { owner?: StaffMember | null; staff?: StaffMember[]; error?: string };
      const bonusBody = await bonusResponse.json() as { bonusBirr?: number; error?: string };
      if (!staffResponse.ok) throw new Error(staffBody.error || t('staffLoadFailed'));
      if (!bonusResponse.ok) throw new Error(bonusBody.error || t('staffLoadFailed'));
      setOwner(staffBody.owner || null);
      setStaff(staffBody.staff || []);
      if (typeof bonusBody.bonusBirr === 'number') setBonusBirr(String(bonusBody.bonusBirr));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('staffLoadFailed'));
    } finally { setLoading(false); }
  }, [token, headers, t]);

  useEffect(() => { void load(); }, [load]);

  const addStaff = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/staff', {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ telegramId: telegramId.trim(), permissions: newPermissions }),
      });
      const body = await response.json() as { staff?: StaffMember; error?: string };
      if (!response.ok || !body.staff) throw new Error(body.error || t('staffAddFailed'));
      setTelegramId('');
      setNewPermissions([...PERMISSIONS]);
      setNotice(t('staffAdded'));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('staffAddFailed'));
    } finally { setBusy(false); }
  };

  const patchStaff = async (member: StaffMember, patch: { active?: boolean; permissions?: Permission[] }) => {
    if (!token) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/admin/staff/${encodeURIComponent(member.id)}`, {
        method: 'PATCH',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || t('staffUpdateFailed'));
      setNotice(t('staffUpdated'));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('staffUpdateFailed'));
    } finally { setBusy(false); }
  };

  const removeStaff = async (member: StaffMember) => {
    if (!token) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/admin/staff/${encodeURIComponent(member.id)}`, { method: 'DELETE', headers: headers() });
      const body = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || t('staffRemoveFailed'));
      setConfirmRemove('');
      setNotice(t('staffRemoved'));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('staffRemoveFailed'));
    } finally { setBusy(false); }
  };

  const saveBonus = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/referral-settings', {
        method: 'PUT',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ bonusBirr: Number(bonusBirr) }),
      });
      const body = await response.json() as { bonusBirr?: number; error?: string };
      if (!response.ok || typeof body.bonusBirr !== 'number') throw new Error(body.error || t('staffBonusFailed'));
      setBonusBirr(String(body.bonusBirr));
      setNotice(t('staffBonusSaved'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('staffBonusFailed'));
    } finally { setBusy(false); }
  };

  if (loading) return <div className="room-admin-state">{t('staffLoading')}</div>;

  return <section className="staff-management">
    {error && <p className="room-admin-error" role="alert">{error}</p>}
    {notice && <p className="room-admin-notice" role="status">{notice}</p>}

    <article className="staff-owner-card">
      <div><span className="staff-label">{t('staffOwner')}</span><h3>{owner?.name || t('staffMainAdmin')}</h3><p>{t('staffOwnerCopy')}</p></div>
      <span className="staff-lock">OWNER</span>
    </article>

    <form className="staff-add-card" onSubmit={(event) => void addStaff(event)}>
      <div className="staff-section-head"><div><span className="staff-label">{t('staffAddTitle')}</span><p>{t('staffAddCopy')}</p></div></div>
      <label>{t('staffTelegramId')}<input inputMode="numeric" pattern="[0-9]{4,20}" maxLength={20} required value={telegramId} onChange={(event) => setTelegramId(event.target.value.replace(/\D/g, ''))} placeholder="123456789"/></label>
      <fieldset className="staff-permission-picker"><legend>{t('staffPermissions')}</legend>
        {PERMISSIONS.map((permission) => <label key={permission} className="staff-check"><input type="checkbox" checked={newPermissions.includes(permission)} onChange={(event) => setNewPermissions((current) => event.target.checked ? [...new Set([...current, permission])] : current.filter((item) => item !== permission))}/><span>{permissionLabel(permission, t)}</span></label>)}
      </fieldset>
      <button className="primary-button" type="submit" disabled={busy || !telegramId || newPermissions.length === 0}>{busy ? t('staffSaving') : t('staffAddButton')}</button>
    </form>

    <div className="staff-list-head"><div><span className="staff-label">{t('staffTeam')}</span><p>{staff.length === 0 ? t('staffEmpty') : t('staffCount').replace('{count}', String(staff.length))}</p></div><button className="staff-link-button" type="button" onClick={() => void load()}>{t('staffRefresh')}</button></div>

    {staff.length === 0 ? <div className="room-admin-state">{t('staffEmptyCopy')}</div> : <div className="staff-list">
      {staff.map((member) => <article className={`staff-card${member.active ? '' : ' disabled'}`} key={member.id}>
        <div className="staff-card-head">
          <div><strong>{member.name || `Telegram ${member.telegramId}`}</strong><small>{t('staffTelegramId')}: {member.telegramId}{member.linked ? '' : ` · ${t('staffNotLinked')}`}</small></div>
          <span className={`staff-role-badge ${member.role}`}>{member.role === 'admin' ? t('staffRoleAdmin') : t('staffRoleSubAdmin')}</span>
        </div>
        <div className="staff-permission-picker">
          {PERMISSIONS.map((permission) => <label key={permission} className="staff-check"><input type="checkbox" checked={member.permissions.includes(permission)} disabled={busy || member.owner} onChange={(event) => void patchStaff(member, { permissions: event.target.checked ? [...new Set([...member.permissions, permission])] : member.permissions.filter((item) => item !== permission) })}/><span>{permissionLabel(permission, t)}</span></label>)}
        </div>
        <div className="staff-card-actions">
          <button type="button" className="secondary-button" disabled={busy || member.owner} onClick={() => void patchStaff(member, { active: !member.active })}>{member.active ? t('staffDisable') : t('staffEnable')}</button>
          {confirmRemove === member.id
            ? <><button type="button" className="staff-danger-button" disabled={busy} onClick={() => void removeStaff(member)}>{t('staffRemoveConfirm')}</button><button type="button" className="staff-link-button" onClick={() => setConfirmRemove('')}>{t('cancelAction')}</button></>
            : <button type="button" className="staff-link-button" disabled={busy} onClick={() => setConfirmRemove(member.id)}>{t('staffRemove')}</button>}
        </div>
      </article>)}
    </div>}

    <form className="staff-bonus-card" onSubmit={(event) => void saveBonus(event)}>
      <div><span className="staff-label">{t('staffReferralBonus')}</span><p>{t('staffReferralBonusCopy')}</p></div>
      <label>{t('staffBonusAmount')}<input type="number" min={1} max={10000} step={1} required value={bonusBirr} onChange={(event) => setBonusBirr(event.target.value)}/></label>
      <button className="secondary-button" type="submit" disabled={busy}>{busy ? t('staffSaving') : t('staffSaveBonus')}</button>
    </form>
  </section>;
}
