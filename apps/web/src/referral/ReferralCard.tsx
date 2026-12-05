import { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslationKey } from '../i18n';

type ReferralData = {
  code: string;
  shareLink: string;
  invited: number;
  deposited: number;
  earned: number;
  bonusBirr: number;
};

type Props = {
  token: string | null;
  t: (key: TranslationKey) => string;
  compact?: boolean;
};

export default function ReferralCard({ token, t, compact = false }: Props) {
  const [data, setData] = useState<ReferralData | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!token) { setData(null); return; }
    let live = true;
    setError('');
    fetch('/api/referrals/me', { headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        const body = await response.json() as ReferralData & { error?: string };
        if (!response.ok) throw new Error(body.error || t('referralUnavailable'));
        if (live) setData(body);
      })
      .catch((cause) => { if (live) setError(cause instanceof Error ? cause.message : t('referralUnavailable')); });
    return () => { live = false; };
  }, [token, t]);

  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  const copy = useCallback(async () => {
    if (!data?.shareLink) return;
    try {
      await navigator.clipboard.writeText(data.shareLink);
      setCopied(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2200);
    } catch { setError(t('referralCopyFailed')); }
  }, [data?.shareLink, t]);

  const share = useCallback(() => {
    if (!data?.shareLink) return;
    const message = t('referralInviteText').replace('{bonus}', String(data.bonusBirr));
    const url = `https://t.me/share/url?url=${encodeURIComponent(data.shareLink)}&text=${encodeURIComponent(message)}`;
    const telegram = window.Telegram?.WebApp;
    if (telegram?.openTelegramLink) telegram.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  }, [data?.bonusBirr, data?.shareLink, t]);

  if (!token) return null;

  return <section className={`referral-card${compact ? ' compact' : ''}`} aria-label={t('referralTitle')}>
    <div className="referral-card-head">
      <div>
        <span className="eyebrow">{t('referralEyebrow')}</span>
        <h2>{t('referralTitle')}</h2>
      </div>
      <span className="referral-bonus-badge">{t('referralBonusBadge').replace('{bonus}', String(data?.bonusBirr ?? 20))}</span>
    </div>
    <p className="referral-copy">{t('referralIntro').replace('{bonus}', String(data?.bonusBirr ?? 20))}</p>
    {error ? <p className="referral-error" role="alert">{error}</p> : !data ? <p className="referral-loading" role="status">{t('referralLoading')}</p> : <>
      <div className="referral-stats">
        <div><span>{t('referralInvited')}</span><strong>{data.invited}</strong></div>
        <div><span>{t('referralDeposited')}</span><strong>{data.deposited}</strong></div>
        <div><span>{t('referralEarned')}</span><strong>{data.earned.toLocaleString()} <small>{t('etb')}</small></strong></div>
      </div>
      <div className="referral-actions">
        <button type="button" className="primary-button referral-share-button" onClick={share}>
          {t('referralShare')}
        </button>
        <button type="button" className="secondary-button referral-copy-button" onClick={() => void copy()}>
          {copied ? t('referralCopied') : t('referralCopyLink')}
        </button>
      </div>
    </>}
  </section>;
}
