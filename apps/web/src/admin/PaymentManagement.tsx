import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { TranslationKey } from '../i18n';

type ProviderId = 'telebirr' | 'ebirr';
type PaymentProvider = { provider: ProviderId; accountLabel: string; accountNumber: string; enabled: boolean; minimumAmount: number; maximumAmount: number; withdrawalMinimumAmount?: number; withdrawalMaximumAmount?: number };
type VerificationCheck = {
  code: string;
  type: 'hard' | 'soft';
  pass: boolean;
  expected: string | null;
  found: string | null;
  label: string;
};
type ParsedReceipt = {
  provider?: string;
  reference: string | null;
  status: string;
  statusText: string | null;
  amountSantim: number | null;
  payerName: string | null;
  payerPhone: string | null;
  receiverName: string | null;
  receiverPhone: string | null;
  dateText: string | null;
  dateTime: string | null;
  recognized?: boolean;
};
type Verification = {
  verdict: string;
  reasonCodes: string[];
  receiptUrl: string | null;
  attempts: number;
  provider?: string;
  fetched_at?: string | null;
  http_status?: number | null;
  parsed?: ParsedReceipt | null;
  checks?: VerificationCheck[];
  raw_excerpt?: string | null;
  updated_at?: string;
};
type PaymentRequest = {
  id: string; user_id: number; player: string; provider: ProviderId; amount: number; balance?: number; status: string; created_at: string;
  review_reason: string | null; simulationOnly?: boolean; provider_reference?: string | null; proof_method?: 'receipt' | 'sms';
  confirmationSms?: string; confirmationSmsPreview?: string; senderPhone?: string; destinationPhone?: string; accountHolderName?: string;
  has_receipt?: number; has_sms?: number; receiptData?: string; flags?: string[];
  verification_status?: string; decided_by?: string | null; decided_at?: string | null; decision_note?: string | null;
  telegram_id?: number; reviewerName?: string | null; reviewed_at?: string | null;
  verification?: Verification | null;
};
type ActivationStatus = { active: boolean; simulationEnabled?: boolean; configured: boolean; record: { minimum_age: number; approved_at: string } | null };
type WalletSummary = { pendingDeposits: number; needsReviewDeposits?: number; pendingWithdrawals: number; approvedWithdrawals: number; completedWithdrawals: number; totalWithdrawalAmount: number; simulationOnly?: boolean };
type CheckerMode = 'off' | 'shadow' | 'auto';
type CheckerSettings = {
  mode: CheckerMode;
  maxAutoApproveSantim: number;
  dailyUserCapSantim: number;
  windowHours: number;
  receivingAccounts: string[];
  allowedReceiptHosts: string[];
};
type ReceiptTestResult = {
  ok: boolean;
  provider?: string;
  url?: string;
  httpStatus?: number | null;
  parsed?: ParsedReceipt;
  excerpt?: string | null;
  reasonCodes?: string[];
  error?: string;
};
type Props = {
  token: string | null;
  t: (key: TranslationKey) => string;
  role: 'admin' | 'sub_admin';
  permissions: Array<'payments.review' | 'content.manage'>;
};
type ErrorBody = { error?: string };
type DepositView = 'needs_review' | 'all';
type Decision = { kind: 'deposits' | 'withdrawals'; row: PaymentRequest; status: string };
type Translate = (key: TranslationKey) => string;

const DEFAULT_CHECKER: CheckerSettings = {
  mode: 'shadow',
  maxAutoApproveSantim: 50_000,
  dailyUserCapSantim: 100_000,
  windowHours: 24,
  receivingAccounts: [],
  allowedReceiptHosts: ['transactioninfo.ethiotelecom.et', 'receipt.ebirr.com'],
};

const REASON_TEXT: Record<string, string> = {
  NO_LINK: 'No receipt link was found in the SMS.',
  LINK_NOT_ALLOWED: 'The receipt link is not from an approved payment host.',
  FETCH_FAILED: 'The receipt page could not be opened.',
  PARSE_FAILED: 'The receipt page could not be read.',
  CHECK_ERROR: 'The automatic check could not finish.',
  NOT_CHECKED: 'The automatic checker is turned off.',
  REF_MATCH: 'The transaction reference does not match the receipt.',
  STATUS_NOT_SUCCESS: 'The payment is not marked successful on the receipt.',
  AMOUNT_MISMATCH: 'The receipt amount is different from the deposit amount.',
  RECEIVER_MISMATCH: 'The receiving account on the receipt is not one of the platform accounts.',
  DATE_IN_FUTURE: 'The receipt date is in the future.',
  TOO_OLD: 'The receipt is older than the allowed time window.',
  REF_ALREADY_USED: 'This transaction reference was already used by another deposit.',
  AMOUNT_ABOVE_AUTO_CAP: 'The amount is above the automatic approval limit.',
  DAILY_CAP_REACHED: 'The player reached the daily automatic approval limit.',
  SENDER_PHONE_MISMATCH: 'The sender phone number on the receipt does not match the player.',
  SMS_REF_MISMATCH: 'The reference inside the SMS does not match the typed reference.',
};

function reasonText(code: string): string {
  return REASON_TEXT[code] || `Unrecognised check result (${code}).`;
}

async function readJson<T>(response: Response): Promise<T & ErrorBody> {
  return await response.json() as T & ErrorBody;
}

function stateLabel(status: string): string {
  return status.replaceAll('_', ' ');
}

function statusLabel(status: string, t: Translate): string {
  const keys: Record<string, TranslationKey> = {
    pending: 'walletStatusPending',
    needs_info: 'walletStatusNeedsInfo',
    approved: 'walletStatusApproved',
    rejected: 'walletStatusRejected',
    reviewing: 'walletStatusReviewing',
    paid: 'walletStatusPaid',
    needs_review: 'adminNeedsReview',
  };
  return keys[status] ? t(keys[status]) : stateLabel(status);
}

function playNotificationTone() {
  try {
    const audio = new AudioContext(); const oscillator = audio.createOscillator(); const gain = audio.createGain();
    oscillator.frequency.value = 880; gain.gain.value = 0.035; oscillator.connect(gain); gain.connect(audio.destination);
    oscillator.start(); oscillator.stop(audio.currentTime + 0.12); oscillator.onended = () => void audio.close();
  } catch { /* Browser audio can be unavailable until the admin enables it. */ }
}

function verificationBadge(row: PaymentRequest, t: Translate): { label: string; tone: string } {
  if (row.status === 'rejected') return { label: t('adminBadgeRejected'), tone: 'bad' };
  if (row.status === 'approved') {
    return row.decided_by === 'auto' || row.verification_status === 'auto_approved'
      ? { label: t('adminBadgeAutoApproved'), tone: 'good' }
      : { label: t('adminBadgeApproved'), tone: 'good' };
  }
  switch (row.verification_status) {
    case 'auto_approved': return { label: t('adminBadgeAutoApproved'), tone: 'good' };
    case 'would_auto_approve': return { label: t('adminBadgeWouldAuto'), tone: 'shadow' };
    case 'needs_review': return { label: t('adminNeedsReview'), tone: 'warn' };
    case 'pending_check': return { label: t('adminBadgeChecking'), tone: 'pending' };
    case 'approved_manual': return { label: t('adminBadgeApprovedManual'), tone: 'good' };
    case 'rejected_manual': return { label: t('adminBadgeRejectedManual'), tone: 'bad' };
    default: return { label: t('adminBadgeNotChecked'), tone: 'neutral' };
  }
}

function normaliseReference(value: string | null | undefined): string {
  return (value || '').replace(/\s+/g, '').toUpperCase();
}

function phoneDigits(value: string | null | undefined): string {
  return (value || '').replace(/\D/g, '').slice(-9);
}

function parsedAmount(parsed: ParsedReceipt | null | undefined): string {
  return parsed?.amountSantim === null || parsed?.amountSantim === undefined ? 'Not found' : `${(parsed.amountSantim / 100).toLocaleString()} Birr`;
}

export default function PaymentManagement({ token, t, role, permissions }: Props) {
  const isAdmin = role === 'admin';
  const canReview = isAdmin || permissions.includes('payments.review');
  const [section, setSection] = useState<'deposits' | 'withdrawals' | 'settings'>('deposits');
  const [depositView, setDepositView] = useState<DepositView>('needs_review');
  const [deposits, setDeposits] = useState<PaymentRequest[]>([]);
  const [withdrawals, setWithdrawals] = useState<PaymentRequest[]>([]);
  const [providers, setProviders] = useState<PaymentProvider[]>([]);
  const [activation, setActivation] = useState<ActivationStatus>({ active: false, configured: false, record: null });
  const [summary, setSummary] = useState<WalletSummary>({ pendingDeposits: 0, pendingWithdrawals: 0, approvedWithdrawals: 0, completedWithdrawals: 0, totalWithdrawalAmount: 0 });
  const [checker, setChecker] = useState<CheckerSettings>(DEFAULT_CHECKER);
  const [checkerKey, setCheckerKey] = useState(0);
  const [testUrl, setTestUrl] = useState('');
  const [testResult, setTestResult] = useState<ReceiptTestResult | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem('dire-wallet-notification-sound') === 'true');
  const [detail, setDetail] = useState<PaymentRequest | null>(null);
  const [search, setSearch] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [decision, setDecision] = useState<Decision | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionReference, setDecisionReference] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);
  const seenPending = useRef<Set<string> | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => { setSearchQuery(search.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (silent = false) => {
    if (!token || !canReview) { setError(t('adminSignIn')); setLoading(false); return; }
    if (!silent) setLoading(true); setError('');
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const depositParams = new URLSearchParams({ view: depositView, page: String(page), limit: '20' });
      if (searchQuery) depositParams.set('q', searchQuery);
      const [depositResponse, summaryResponse] = await Promise.all([
        fetch(`/api/admin/wallet/deposits?${depositParams}`, { headers }),
        fetch('/api/admin/wallet/summary', { headers }),
      ]);
      const [depositData, summaryData] = await Promise.all([
        readJson<{ requests: PaymentRequest[]; total?: number; page?: number }>(depositResponse),
        readJson<WalletSummary>(summaryResponse),
      ]);
      if (!depositResponse.ok || !summaryResponse.ok) throw new Error(depositData.error || summaryData.error || 'Payment records could not be loaded.');
      setDeposits(depositData.requests || []);
      setTotal(depositData.total || 0);
      setSummary(summaryData);

      if (isAdmin) {
        try {
          const [withdrawalResponse, settingsResponse, activationResponse, checkerResponse] = await Promise.all([
            fetch('/api/admin/wallet/withdrawals', { headers }),
            fetch('/api/admin/wallet/settings', { headers }),
            fetch('/api/admin/activation', { headers }),
            fetch('/api/admin/wallet/checker', { headers }),
          ]);
          const [withdrawalData, settingsData, activationData, checkerData] = await Promise.all([
            readJson<{ requests: PaymentRequest[] }>(withdrawalResponse),
            readJson<{ providers: PaymentProvider[]; simulationEnabled?: boolean }>(settingsResponse),
            readJson<ActivationStatus>(activationResponse),
            readJson<{ settings: CheckerSettings }>(checkerResponse),
          ]);
          if (!withdrawalResponse.ok || !settingsResponse.ok || !activationResponse.ok || !checkerResponse.ok) throw new Error(withdrawalData.error || settingsData.error || activationData.error || checkerData.error || 'Admin payment settings could not be loaded.');
          setWithdrawals(withdrawalData.requests || []); setProviders(settingsData.providers || []);
          if (checkerData.settings) setChecker(checkerData.settings);
          setActivation({ ...activationData, simulationEnabled: settingsData.simulationEnabled ?? activationData.simulationEnabled });
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Admin payment settings could not be loaded.');
        }
      }

      const nextPending = new Set([...(depositData.requests || []).filter((row) => ['pending', 'needs_info'].includes(row.status)).map((row) => `deposit:${row.id}`)]);
      if (seenPending.current && [...nextPending].some((id) => !seenPending.current!.has(id))) {
        setNotice(t('adminNewRequest')); if (soundEnabled) playNotificationTone();
      }
      seenPending.current = nextPending;
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Payment records could not be loaded.'); }
    finally { if (!silent) setLoading(false); }
  }, [token, canReview, isAdmin, depositView, page, searchQuery, soundEnabled, t]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const timer = window.setInterval(() => void load(true), 15000); return () => window.clearInterval(timer); }, [load]);

  const openDetail = async (row: PaymentRequest, kind: 'deposits' | 'withdrawals') => {
    if (!token) return;
    setError(''); setDetail({ ...row });
    try {
      const response = await fetch(`/api/admin/wallet/${kind}/${encodeURIComponent(row.id)}`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await readJson<{ request: PaymentRequest }>(response);
      if (!response.ok || !data.request) throw new Error(data.error || 'Request details could not be loaded.');
      setDetail(data.request);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Request details could not be loaded.'); }
  };

  const openDecision = (kind: 'deposits' | 'withdrawals', row: PaymentRequest, status: string) => {
    setDecision({ kind, row, status });
    setDecisionReason('');
    setDecisionReference('');
    setConfirmChecked(false);
    setError('');
    setNotice('');
  };

  const submitDecision = async () => {
    if (!token || !decision) return;
    const { kind, row, status } = decision;
    if ((status === 'rejected' || status === 'needs_info') && decisionReason.trim().length < 3) {
      setError(t('adminReasonRequired')); return;
    }
    if (status === 'paid' && decisionReference.trim().length < 3) {
      setError(t('adminPayEnterPayoutRef')); return;
    }
    if (kind === 'deposits' && status === 'approved' && !confirmChecked) {
      setError(t('adminConfirmRequired')); return;
    }
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/admin/wallet/${kind}/${encodeURIComponent(row.id)}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          status,
          reason: decisionReason.trim(),
          paymentReference: decisionReference.trim(),
          ...(kind === 'deposits' && status === 'approved' ? { confirm: true } : {}),
        }),
      });
      const result = await readJson<{ ok?: boolean }>(response);
      if (!response.ok) throw new Error(result.error || 'The request could not be reviewed.');
      setNotice(kind === 'deposits' && status === 'approved' ? t('adminDepositApproved') : kind === 'withdrawals' && status === 'rejected' ? 'Withdrawal rejected; the reserved Birr was returned to the wallet.' : kind === 'withdrawals' && status === 'paid' ? 'Withdrawal marked complete with its transfer reference.' : kind === 'withdrawals' && status === 'approved' ? 'Withdrawal approved. Send the transfer, then mark it complete with its reference.' : `${kind === 'deposits' ? 'Deposit' : 'Withdrawal'} marked ${stateLabel(status)}.`);
      setDecision(null); setDetail(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The request could not be reviewed.'); }
    finally { setBusy(false); }
  };

  const recheck = async (row: PaymentRequest) => {
    if (!token) return;
    setBusy(true); setError(''); setNotice(''); setTestResult(null);
    try {
      const response = await fetch(`/api/admin/wallet/deposits/${encodeURIComponent(row.id)}/recheck`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      const data = await readJson<{ ok?: boolean; outcome?: { verdict?: string; reasonCodes?: string[]; error?: string } }>(response);
      if (!response.ok || !data.outcome) throw new Error(data.error || data.outcome?.error || 'The deposit could not be re-checked.');
      const verdict = data.outcome.verdict || 'unknown';
      const reasons = (data.outcome.reasonCodes || []).map(reasonText);
      setNotice(`Re-check finished: ${stateLabel(verdict)}.${reasons.length ? ` ${reasons.join(' ')}` : ''}`);
      setDetail(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The deposit could not be re-checked.'); }
    finally { setBusy(false); }
  };

  const saveChecker = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) || '').trim();
    const settings: CheckerSettings = {
      mode: value('mode') as CheckerMode,
      maxAutoApproveSantim: Math.round(Number(value('maxAutoApproveBirr')) * 100),
      dailyUserCapSantim: Math.round(Number(value('dailyUserCapBirr')) * 100),
      windowHours: Number(value('windowHours')),
      receivingAccounts: value('receivingAccounts').split('\n').map((item) => item.trim()).filter(Boolean),
      allowedReceiptHosts: value('allowedReceiptHosts').split('\n').map((item) => item.trim().toLowerCase()).filter(Boolean),
    };
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/wallet/checker', {
        method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const result = await readJson<{ settings?: CheckerSettings }>(response);
      if (!response.ok || !result.settings) throw new Error(result.error || 'Checker settings could not be saved.');
      setChecker(result.settings); setCheckerKey((value) => value + 1);
      setNotice(`Automatic checker saved in ${result.settings.mode} mode.${result.settings.mode === 'auto' ? ' Passing deposits will be credited automatically.' : result.settings.mode === 'shadow' ? ' Results are recorded but deposits stay manual.' : ' Automatic checking is off.'}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Checker settings could not be saved.'); }
    finally { setBusy(false); }
  };

  const testReceipt = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    setBusy(true); setError(''); setNotice(''); setTestResult(null);
    try {
      const response = await fetch('/api/admin/wallet/checker/test', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ url: testUrl }),
      });
      const result = await readJson<ReceiptTestResult>(response);
      if (!response.ok) throw new Error(result.error || 'The receipt link could not be tested.');
      setTestResult(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The receipt link could not be tested.'); }
    finally { setBusy(false); }
  };

  const saveSettings = async (event: FormEvent) => {
    event.preventDefault();
    if (!token || providers.length !== 2) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/wallet/settings', {
        method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ providers: providers.map(({ provider, accountLabel, accountNumber, enabled }) => ({ provider, accountLabel, accountNumber, enabled })) }),
      });
      const result = await readJson<{ providers: PaymentProvider[] }>(response);
      if (!response.ok || !result.providers) throw new Error(result.error || 'Payment settings could not be saved.');
      setProviders(result.providers); setNotice(activation.active ? 'Payment accounts saved.' : 'Payment accounts saved. No payment will be processed until the authorization gate is active.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Payment settings could not be saved.'); }
    finally { setBusy(false); }
  };

  const saveActivationEvidence = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    const form = new FormData(event.currentTarget as HTMLFormElement);
    const value = (name: string) => String(form.get(name) || '').trim();
    const licenseReferences = value('licenseReferences').split('\n').map((item) => item.trim()).filter(Boolean);
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/admin/activation', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({
        counselApproval: value('counselApproval'), licenseReview: value('licenseReview'), licenseReferences,
        providerApprovals: { telebirr: value('telebirrApproval'), ebirr: value('ebirrApproval') },
        telegramApproval: value('telegramApproval'), nationalBankReview: value('nationalBankReview'),
        ageVerificationMethod: value('ageVerificationMethod'), responsiblePlayPolicy: value('responsiblePlayPolicy'),
        privacyReview: value('privacyReview'), minimumAge: Number(value('minimumAge')), ownerSignedAt: value('ownerSignedAt'),
      }) });
      const data = await readJson<{ recorded?: boolean }>(response);
      if (!response.ok || !data.recorded) throw new Error(data.error || 'Approval evidence could not be recorded.');
      setNotice('Approval evidence recorded. Live money remains locked until approved production settings are enabled.');
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Approval evidence could not be recorded.'); }
    finally { setBusy(false); }
  };

  const needsReviewCount = summary.needsReviewDeposits ?? summary.pendingDeposits;
  const rows = section === 'deposits' ? deposits : withdrawals;
  const pages = Math.max(1, Math.ceil(total / 20));
  const counts = { deposits: needsReviewCount, withdrawals: summary.pendingWithdrawals };
  const toggleSound = () => setSoundEnabled((enabled) => { localStorage.setItem('dire-wallet-notification-sound', String(!enabled)); return !enabled; });

  const detailVerification = detail?.verification || null;
  const detailParsed = detailVerification?.parsed || null;
  const compareRows = detail && section === 'deposits' ? [
    {
      label: 'Amount',
      submitted: `${detail.amount.toLocaleString()} Birr`,
      receipt: parsedAmount(detailParsed),
      mismatch: Boolean(detailParsed) && detailParsed?.amountSantim !== Math.round(detail.amount * 100),
    },
    {
      label: 'Reference',
      submitted: detail.provider_reference || 'Not provided',
      receipt: detailParsed?.reference || 'Not found',
      mismatch: Boolean(detailParsed) && normaliseReference(detail.provider_reference) !== normaliseReference(detailParsed?.reference),
    },
    {
      label: 'Sender phone',
      submitted: detail.senderPhone || 'Not provided',
      receipt: detailParsed?.payerPhone || 'Not found',
      mismatch: Boolean(detail.senderPhone && detailParsed?.payerPhone) && phoneDigits(detail.senderPhone) !== phoneDigits(detailParsed?.payerPhone),
    },
    {
      label: 'Receiving account',
      submitted: 'Checked against platform accounts',
      receipt: detailParsed?.receiverPhone || detailParsed?.receiverName || 'Not found',
      mismatch: Boolean(detailParsed) && !detailParsed?.receiverPhone,
    },
    {
      label: 'Payment status',
      submitted: statusLabel(detail.status, t),
      receipt: detailParsed?.statusText || detailParsed?.status || 'Not found',
      mismatch: Boolean(detailParsed) && detailParsed?.status !== 'success',
    },
    {
      label: 'Date',
      submitted: new Date(detail.created_at).toLocaleString(),
      receipt: detailParsed?.dateTime ? new Date(detailParsed.dateTime).toLocaleString() : detailParsed?.dateText || 'Not found',
      mismatch: false,
    },
  ] : [];

  return <section className="payment-management">
    {isAdmin && <div className="payment-tab-row" role="tablist" aria-label={t('adminPayTabs')}>
      {(['deposits', 'withdrawals', 'settings'] as const).map((item) => <button key={item} role="tab" aria-selected={section === item} className={section === item ? 'selected' : ''} onClick={() => { setSection(item); setDetail(null); setError(''); setNotice(''); }}>
        {item === 'deposits' ? t('adminPayDepositTab') : item === 'withdrawals' ? t('adminPayWithdrawalTab') : t('adminPaySettingsTab')}{item === 'deposits' && counts.deposits > 0 && <b>{counts.deposits}</b>}{item === 'withdrawals' && counts.withdrawals > 0 && <b>{counts.withdrawals}</b>}
      </button>)}
    </div>}
    <div className="payment-safety-note"><strong>{isAdmin ? (activation.active ? t('adminPayLiveActive') : t('adminPayGateLocked')) : t('adminPayStaffReview')}</strong><span>{isAdmin ? (activation.active ? t('adminPayLiveCopy') : t('adminMoneyOffCopy')) : t('adminPayStaffReviewCopy')}</span></div>
    {section !== 'settings' && <div className="payment-summary-grid" aria-label={t('adminPayTotalsLabel')}>{isAdmin ? <><article><span>{t('adminPayPendingDeposits')}</span><strong>{summary.pendingDeposits}</strong></article><article><span>{t('adminPayPendingWithdrawals')}</span><strong>{summary.pendingWithdrawals}</strong></article><article><span>{t('adminPayApprovedWithdrawals')}</span><strong>{summary.approvedWithdrawals}</strong></article><article><span>{t('adminPayCompletedWithdrawals')}</span><strong>{summary.completedWithdrawals}</strong></article><article><span>{t('adminPayTotalWithdrawal')}</span><strong>{summary.totalWithdrawalAmount.toLocaleString()} Birr</strong></article></> : <><article><span>{t('adminNeedsReview')}</span><strong>{needsReviewCount}</strong></article><article><span>{t('adminPayShowing')}</span><strong>{rows.length}</strong></article></>}</div>}
    {section !== 'settings' && <div className="payment-notification-control"><span>{t('adminPayAutoRefresh')}</span><button type="button" className="staff-link-button" aria-pressed={soundEnabled} onClick={toggleSound}>{soundEnabled ? t('adminPaySoundOn') : t('adminPaySoundOff')}</button></div>}
    {error && <p className="room-admin-error" role="alert">{error}</p>}{notice && <p className="room-admin-notice" role="status">{notice}</p>}
    {loading ? <div className="room-admin-state">{t('adminPayLoading')}</div> : section === 'settings' ? <>
      <form className="payment-settings-grid" onSubmit={(event) => void saveSettings(event)}>
      {(['telebirr', 'ebirr'] as ProviderId[]).map((id) => {
        const item = providers.find((entry) => entry.provider === id);
        if (!item) return null;
        return <fieldset key={id} className="payment-provider-setting"><legend>{id === 'telebirr' ? 'Telebirr' : 'eBirr'}</legend>
          <label>Receiving account label<input maxLength={100} value={item.accountLabel} onChange={(event) => setProviders((list) => list.map((entry) => entry.provider === id ? { ...entry, accountLabel: event.target.value } : entry))} placeholder="Leave blank until confirmed"/></label>
          <label>Receiving phone number<input type="tel" inputMode="tel" value={item.accountNumber} onChange={(event) => setProviders((list) => list.map((entry) => entry.provider === id ? { ...entry, accountNumber: event.target.value } : entry))}/></label>
          <label className="payment-enabled-toggle"><input type="checkbox" checked={item.enabled} disabled={!activation.active && !activation.simulationEnabled} onChange={(event) => setProviders((list) => list.map((entry) => entry.provider === id ? { ...entry, enabled: event.target.checked } : entry))}/> Make this method available to users</label>
          <small>Minimum request: {item.minimumAmount} Birr · Maximum request: {item.maximumAmount} Birr</small>
        </fieldset>;
      })}
      <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment settings'}</button>
      </form>
      <div className="payment-safety-note"><strong>{activation.active ? 'Production status' : 'Wallet settings'}</strong><span>{activation.active ? 'Live payment settings are active.' : 'Runtime flags still keep real money disabled.'} {activation.configured ? 'Production flags are configured.' : 'Live money remains disabled.'} {activation.record ? `Recorded minimum age: ${activation.record.minimum_age}+.` : 'No approval evidence record is on file.'}</span></div>
      <form className="payment-settings-grid" onSubmit={(event) => void saveActivationEvidence(event)}><fieldset className="payment-provider-setting"><legend>Required approval evidence</legend>
        <label>Legal counsel approval reference<input name="counselApproval" required minLength={3}/></label>
        <label>License review reference<input name="licenseReview" required minLength={3}/></label>
        <label>Related license references (one per line)<textarea name="licenseReferences" rows={3}/></label>
        <label>Telebirr merchant approval reference<input name="telebirrApproval" required minLength={3}/></label>
        <label>eBirr merchant approval reference<input name="ebirrApproval" required minLength={3}/></label>
        <label>Telegram approval reference<input name="telegramApproval" required minLength={3}/></label>
        <label>National Bank review reference<input name="nationalBankReview" required minLength={3}/></label>
        <label>Age verification method reference<input name="ageVerificationMethod" required minLength={3}/></label>
        <label>Responsible play policy reference<input name="responsiblePlayPolicy" required minLength={3}/></label>
        <label>Privacy review reference<input name="privacyReview" required minLength={3}/></label>
        <label>Minimum age<input name="minimumAge" type="number" min={18} max={120} defaultValue={18} required/></label>
        <label>Owner approval date<input name="ownerSignedAt" type="date" max={new Date().toISOString().slice(0, 10)} required/></label>
      </fieldset><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Recording…' : 'Record approval evidence'}</button></form>
    </> : <>
      {isAdmin && section === 'deposits' && <details className="payment-checker-card">
        <summary><span><strong>Automatic receipt checker</strong><small>{checker.mode === 'auto' ? 'Auto mode: passing deposits are credited automatically.' : checker.mode === 'shadow' ? 'Shadow mode: checks are recorded, decisions stay manual.' : 'Off: no automatic receipt checks.'}</small></span><span className={`payment-verification-badge ${checker.mode === 'auto' ? 'good' : checker.mode === 'shadow' ? 'shadow' : 'neutral'}`}>{checker.mode}</span></summary>
        <form key={checkerKey} className="payment-checker-form" onSubmit={(event) => void saveChecker(event)}>
          <label>Mode<select name="mode" defaultValue={checker.mode}>
            <option value="off">Off — manual review only</option>
            <option value="shadow">Shadow — record only, never credit</option>
            <option value="auto">Auto — credit passing deposits</option>
          </select></label>
          <label>Maximum auto-approved deposit (Birr)<input name="maxAutoApproveBirr" type="number" min="0.01" step="0.01" defaultValue={(checker.maxAutoApproveSantim / 100).toFixed(2)} required/></label>
          <label>Daily auto-approved limit per player (Birr)<input name="dailyUserCapBirr" type="number" min="0.01" step="0.01" defaultValue={(checker.dailyUserCapSantim / 100).toFixed(2)} required/></label>
          <label>Receipt time window (hours)<input name="windowHours" type="number" min={1} max={168} defaultValue={checker.windowHours} required/></label>
          <label className="payment-checker-wide">Platform receiving accounts (one per line)<textarea name="receivingAccounts" rows={3} defaultValue={checker.receivingAccounts.join('\n')} placeholder="09xxxxxxxx" required/></label>
          <label className="payment-checker-wide">Allowed receipt hosts (one per line)<textarea name="allowedReceiptHosts" rows={2} defaultValue={checker.allowedReceiptHosts.join('\n')} required/></label>
          <div className="payment-checker-actions"><button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save checker settings'}</button><small>Auto mode stays capped by both limits and never auto-rejects.</small></div>
        </form>
        <form className="payment-checker-test" onSubmit={(event) => void testReceipt(event)}>
          <label>Dry-run test link<input type="url" value={testUrl} onChange={(event) => setTestUrl(event.target.value)} placeholder="https://transactioninfo.ethiotelecom.et/…" maxLength={2048} required/></label>
          <button className="secondary-button" type="submit" disabled={busy || !testUrl.trim()}>Test receipt link</button>
        </form>
        {testResult && <div className={`payment-checker-result ${testResult.ok ? 'ok' : 'fail'}`}>
          <strong>{testResult.ok ? 'Receipt page recognised' : 'Receipt page not recognised'}</strong>
          {testResult.error && <span>{testResult.error}</span>}
          {testResult.parsed && <dl>
            <div><dt>Reference</dt><dd>{testResult.parsed.reference || 'Not found'}</dd></div>
            <div><dt>Amount</dt><dd>{parsedAmount(testResult.parsed)}</dd></div>
            <div><dt>Status</dt><dd>{testResult.parsed.statusText || testResult.parsed.status}</dd></div>
            <div><dt>Receiver</dt><dd>{testResult.parsed.receiverPhone || testResult.parsed.receiverName || 'Not found'}</dd></div>
            <div><dt>Date</dt><dd>{testResult.parsed.dateText || 'Not found'}</dd></div>
            <div><dt>HTTP</dt><dd>{testResult.httpStatus ?? '—'}</dd></div>
          </dl>}
          {(testResult.reasonCodes || []).length > 0 && <ul>{testResult.reasonCodes!.map((code) => <li key={code}>{reasonText(code)}</li>)}</ul>}
          {testResult.excerpt && <details><summary>Page excerpt</summary><pre>{testResult.excerpt}</pre></details>}
        </div>}
      </details>}
      <div className="payment-list-heading"><div><span className="staff-label">{section === 'deposits' ? t('adminPayDepositList') : t('adminPayWithdrawalList')}</span><p>{t('adminPayTotal').replace('{count}', String(total))} · {section === 'deposits' && depositView === 'needs_review' ? t('adminPayOldestFirst') : t('adminPayNewestFirst')}</p></div><div className="payment-list-controls"><input className="payment-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('adminPaySearchPlaceholder')} aria-label={t('adminPaySearchLabel')}/><button className="staff-link-button" onClick={() => void load()}>{t('staffRefresh')}</button></div></div>
      {section === 'deposits' && <div className="payment-filter-row" role="group" aria-label={t('adminPayDepositView')}>
        <button type="button" className={depositView === 'needs_review' ? 'selected' : ''} aria-pressed={depositView === 'needs_review'} onClick={() => { setDepositView('needs_review'); setPage(1); }}>{t('adminNeedsReview')}{needsReviewCount > 0 ? ` (${needsReviewCount})` : ''}</button>
        <button type="button" className={depositView === 'all' ? 'selected' : ''} aria-pressed={depositView === 'all'} onClick={() => { setDepositView('all'); setPage(1); }}>{t('adminPayAllDeposits')}</button>
      </div>}
      {rows.length === 0 ? <div className="room-admin-state">{section === 'deposits' && depositView === 'needs_review' ? t('adminPayNoWaiting') : section === 'deposits' ? t('adminPayNoMatchingDeposit') : t('adminPayNoMatchingWithdrawal')}</div> : <div className="payment-request-list">{rows.map((row) => {
        const badge = verificationBadge(row, t);
        const reasons = row.verification?.reasonCodes || [];
        return <article key={row.id} className="payment-request-card">
          <div className="payment-request-main"><div><small>{row.id} · {new Date(row.created_at).toLocaleString()}</small><h3>{row.amount.toLocaleString()} Birr</h3><span>{row.player || t('marketPlayer')} · {t('staffTelegramId')} {row.telegram_id ?? '—'} · User ID {row.user_id ?? '—'} · {row.provider === 'telebirr' ? 'Telebirr' : 'eBirr'}</span></div><div className="payment-card-badges"><span className={`room-admin-status ${row.status || 'pending'}`}>{statusLabel(row.status || 'pending', t)}</span>{section === 'deposits' && <span className={`payment-verification-badge ${badge.tone}`}>{badge.label}</span>}</div></div>
          <div className="payment-request-meta">
            {section === 'deposits' ? <span>{t('adminPaySender')}: {row.senderPhone || t('adminPayNotProvided')}</span> : <span>{t('adminPayRecipient')}: {row.destinationPhone || t('adminPayNotProvided')}</span>}
            {section === 'withdrawals' && <span>{t('adminPayBalance')}: {(row.balance || 0).toLocaleString()} Birr</span>}
            {row.provider_reference && <span>{t('adminPayReference')}: {row.provider_reference}</span>}
            {section === 'deposits' && (row.has_receipt || row.receiptData) ? <span>{t('adminPayReceiptAttached')}</span> : null}
            {section === 'deposits' && (row.has_sms || row.confirmationSmsPreview) ? <span>{t('adminPaySmsAttached')}</span> : null}
            {row.reviewed_at && <span>{t('adminPayReviewedBy').replace('{time}', new Date(row.reviewed_at).toLocaleString()).replace('{name}', row.reviewerName || '—')}</span>}
            {row.decision_note && <span className="payment-sms-preview">{t('adminPayNote')}: {row.decision_note}</span>}
            {section === 'deposits' && row.confirmationSmsPreview && <span className="payment-sms-preview">SMS: {row.confirmationSmsPreview}</span>}
          </div>
          {reasons.length > 0 && <div className="payment-reason-list">{reasons.slice(0, 3).map((code) => <span key={code}>{reasonText(code)}</span>)}</div>}
          {row.flags && row.flags.length > 0 && <div className="payment-flags">{row.flags.map((flag) => <span key={flag} className={`payment-flag payment-flag-${flag}`}>{flag.replaceAll('_', ' ')}</span>)}</div>}
          <button className="room-admin-view" onClick={() => void openDetail(row, section)}>{section === 'deposits' ? t('adminPayReviewDeposit') : t('adminPayViewRequest')}</button>
        </article>;
      })}</div>}
      {section === 'deposits' && pages > 1 && <div className="payment-pagination"><button type="button" className="secondary-button" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>{t('adminPayPrevious')}</button><span>{t('adminPayPage').replace('{page}', String(page)).replace('{pages}', String(pages))}</span><button type="button" className="secondary-button" disabled={page >= pages || loading} onClick={() => setPage((value) => Math.min(pages, value + 1))}>{t('adminPayNext')}</button></div>}
    </>}
    {detail && <div className="room-detail-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}><aside className="room-detail-panel payment-detail-panel" role="dialog" aria-modal="true" aria-label="Payment request details">
      <header><div><span className="staff-label">{t('adminPayRequestDetails')}</span><h3>{detail.id}</h3></div><button className="staff-link-button" onClick={() => setDetail(null)}>{t('close')}</button></header>
      {section === 'deposits' && <div className="payment-detail-badges"><span className={`room-admin-status ${detail.status || 'pending'}`}>{statusLabel(detail.status || 'pending', t)}</span><span className={`payment-verification-badge ${verificationBadge(detail, t).tone}`}>{verificationBadge(detail, t).label}</span>{detail.decided_by && <span className="payment-detail-decision">{t('adminPayDecidedBy').replace('{name}', detail.decided_by === 'auto' ? t('adminPayAutoChecker') : detail.reviewerName || t('adminPayStaffName').replace('{id}', detail.decided_by))}</span>}</div>}
      <dl className="payment-detail-grid">
        <div><dt>Player</dt><dd>{detail.player || 'User'}</dd></div>
        <div><dt>{t('staffTelegramId')}</dt><dd>{detail.telegram_id ?? '—'}</dd></div>
        <div><dt>User ID</dt><dd>{detail.user_id ?? '—'}</dd></div>
        <div><dt>Method</dt><dd>{detail.provider === 'telebirr' ? 'Telebirr' : 'eBirr'}</dd></div>
        <div><dt>Amount</dt><dd>{detail.amount} Birr</dd></div>
        {detail.balance !== undefined && <div><dt>Current wallet balance</dt><dd>{detail.balance} Birr</dd></div>}
        <div><dt>Status</dt><dd>{statusLabel(detail.status || 'pending', t)}</dd></div>
        <div><dt>{section === 'deposits' ? 'Sender phone' : 'Recipient phone'}</dt><dd>{(section === 'deposits' ? detail.senderPhone : detail.destinationPhone) || 'Not provided'}</dd></div>
        {detail.accountHolderName && <div><dt>Account holder</dt><dd>{detail.accountHolderName}</dd></div>}
        <div><dt>Transaction reference</dt><dd>{detail.provider_reference || 'Not found'}</dd></div>
        <div><dt>Submitted</dt><dd>{detail.created_at ? new Date(detail.created_at).toLocaleString() : '—'}</dd></div>
        {detail.reviewed_at && <div><dt>{t('adminPayReviewedAt')}</dt><dd>{new Date(detail.reviewed_at).toLocaleString()}{detail.reviewerName ? ` · ${detail.reviewerName}` : ''}</dd></div>}
        {detail.decision_note && <div><dt>{t('adminPayDecisionNote')}</dt><dd>{detail.decision_note}</dd></div>}
      </dl>
      {section === 'deposits' && <>
        <h4>Submitted vs receipt</h4>
        {detailVerification ? <div className="payment-compare" role="table" aria-label="Submitted and receipt comparison">
          <div className="payment-compare-row payment-compare-head" role="row"><span role="columnheader">Field</span><span role="columnheader">Submitted</span><span role="columnheader">Receipt</span></div>
          {compareRows.map((row) => <div key={row.label} className={`payment-compare-row${row.mismatch ? ' mismatch' : ''}`} role="row"><span role="rowheader">{row.label}</span><span role="cell">{row.submitted}</span><span role="cell">{row.receipt}</span></div>)}
        </div> : <p className="payment-safety-note"><strong>No checker result yet</strong><span>The automatic check has not produced a result for this deposit. You can re-check it below.</span></p>}
        {detailVerification && <div className="payment-check-summary">
          <div><span>Verdict</span><strong>{stateLabel(detailVerification.verdict)}</strong></div>
          <div><span>Attempts</span><strong>{detailVerification.attempts}</strong></div>
          <div><span>Fetched</span><strong>{detailVerification.fetched_at ? new Date(detailVerification.fetched_at).toLocaleString() : '—'}</strong></div>
          <div><span>HTTP</span><strong>{detailVerification.http_status ?? '—'}</strong></div>
        </div>}
        {detailVerification && (detailVerification.reasonCodes || []).length > 0 && <div className="payment-reason-panel"><strong>Why this needs attention</strong><ul>{detailVerification.reasonCodes.map((code) => <li key={code}>{reasonText(code)}</li>)}</ul></div>}
        {detailVerification?.checks && detailVerification.checks.length > 0 && <details className="payment-checks" open><summary>All checker results ({detailVerification.checks.filter((check) => check.pass).length}/{detailVerification.checks.length} passed)</summary><ul>{detailVerification.checks.map((check) => <li key={check.code} className={check.pass ? 'pass' : 'fail'}><span>{check.pass ? '✓' : '✕'} {check.label}</span><small>Expected: {check.expected || '—'} · Found: {check.found || '—'}</small></li>)}</ul></details>}
        {detailVerification?.receiptUrl && /^https:\/\//i.test(detailVerification.receiptUrl) && <p className="payment-receipt-link"><a href={detailVerification.receiptUrl} target="_blank" rel="noreferrer">Open receipt page</a></p>}
        {detailVerification?.raw_excerpt && <details className="payment-checks"><summary>Receipt page excerpt</summary><pre>{detailVerification.raw_excerpt}</pre></details>}
      </>}
      {detail.flags && detail.flags.length > 0 && <div className="payment-flags payment-flags-detail">{detail.flags.map((flag) => <span key={flag} className={`payment-flag payment-flag-${flag}`}>{flag.replaceAll('_', ' ')}</span>)}</div>}
      {detail.receiptData && <figure className="payment-receipt"><img src={detail.receiptData} alt="Uploaded payment receipt"/><figcaption>Payment receipt</figcaption></figure>}
      {detail.confirmationSms && <div className="payment-safety-note payment-sms-full"><strong>Raw payment SMS</strong><pre>{detail.confirmationSms}</pre></div>}
      {detail.review_reason && <p className="payment-safety-note"><strong>Review note</strong><span>{detail.review_reason}</span></p>}
      {canReview && (section === 'withdrawals' && detail.status === 'approved' ? <div className="payment-review-actions"><button className="primary-button" disabled={busy} onClick={() => openDecision('withdrawals', detail, 'paid')}>{t('adminPayMarkComplete')}</button></div> : detail.status === 'pending' || detail.status === 'needs_info' || detail.status === 'reviewing' ? <div className="payment-review-actions">
        {section === 'deposits' ? <><button className="secondary-button" disabled={busy} onClick={() => void recheck(detail)}>{t('adminPayRecheck')}</button><button className="secondary-button" disabled={busy} onClick={() => openDecision('deposits', detail, 'needs_info')}>{t('adminPayRequestInfo')}</button><button className="secondary-button" disabled={busy} onClick={() => openDecision('deposits', detail, 'rejected')}>{t('adminPayDisapprove')}</button><button className="primary-button" disabled={busy || (!detail.confirmationSms && !detail.receiptData && !detail.has_sms && !detail.has_receipt)} onClick={() => openDecision('deposits', detail, 'approved')}>{t('adminPayApproveDeposit')}</button></> : <><button className="secondary-button" disabled={busy} onClick={() => openDecision('withdrawals', detail, 'reviewing')}>{t('adminPayMarkReviewing')}</button><button className="secondary-button" disabled={busy} onClick={() => openDecision('withdrawals', detail, 'rejected')}>{t('adminPayRejectReturn')}</button><button className="primary-button" disabled={busy} onClick={() => openDecision('withdrawals', detail, 'approved')}>{t('adminPayApprovePayout')}</button></>}
      </div> : <p className="payment-safety-note"><strong>{detail.status === 'paid' ? t('adminPayCompleted') : t('adminPayAlreadyReviewed')}</strong><span>{detail.status === 'paid' ? t('adminPayPayoutRecorded') : detail.status === 'approved' && section === 'withdrawals' ? t('adminPayAwaitingTransfer') : detail.status === 'approved' ? t('adminPayCreditedLocked') : t('adminPayLockedAfterDecision')}</span></p>)}
    </aside></div>}
    {decision && <div className="room-detail-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDecision(null); }}>
      <aside className="room-detail-panel payment-decision-panel" role="dialog" aria-modal="true" aria-label={t('adminPayConfirmDecision')}>
        <header><div><span className="staff-label">{t('adminPayConfirmDecision')}</span><h3>{decision.status === 'approved' ? t('adminPayApprove') : decision.status === 'rejected' ? t('adminPayDisapprove') : decision.status === 'needs_info' ? t('adminPayRequestInfo') : decision.status === 'paid' ? t('adminPayMarkComplete') : t('adminPayUpdateRequest')}</h3></div><button type="button" className="staff-link-button" disabled={busy} onClick={() => setDecision(null)}>{t('close')}</button></header>
        <div className="payment-decision-summary"><strong>{decision.row.amount.toLocaleString()} Birr</strong><span>{decision.row.player || t('marketPlayer')} · {t('staffTelegramId')} {decision.row.telegram_id ?? '—'} · {decision.row.provider === 'telebirr' ? 'Telebirr' : 'eBirr'}</span><small>{decision.row.id}</small></div>
        {decision.kind === 'deposits' && decision.status === 'approved' && <div className="payment-decision-confirm">
          <p><strong>{t('adminPayApproveWarningTitle')}</strong> {t('adminPayApproveWarning')}</p>
          <label className="staff-check"><input type="checkbox" checked={confirmChecked} onChange={(event) => setConfirmChecked(event.target.checked)}/><span>{t('adminPayApproveCheck')}</span></label>
        </div>}
        {(decision.status === 'rejected' || decision.status === 'needs_info') && <div className="payment-decision-reasons">
          <span>{decision.status === 'rejected' ? t('adminPayReasonDisapprove') : t('adminPayInfoNeeded')}</span>
          <div className="payment-reason-presets">
            {(decision.status === 'rejected'
              ? [t('adminPayReasonAmount'), t('adminPayReasonUsed'), t('adminPayReasonNotReceived'), t('adminPayReasonUnreadable')]
              : [t('adminPayReasonClearer'), t('adminPayReasonFullSms'), t('adminPayReasonReference'), t('adminPayReasonPhone')]
            ).map((reason) => <button type="button" key={reason} className={decisionReason === reason ? 'selected' : ''} onClick={() => setDecisionReason(reason)}>{reason}</button>)}
          </div>
          <label>{t('adminPayMessagePlayer')}<textarea rows={3} maxLength={500} value={decisionReason} onChange={(event) => setDecisionReason(event.target.value)} placeholder={t('adminPayMessagePlaceholder')}/></label>
        </div>}
        {decision.status === 'paid' && <label className="payment-decision-reference">{t('adminPayPayoutReference')}<input value={decisionReference} maxLength={100} onChange={(event) => setDecisionReference(event.target.value)} placeholder={t('adminPayPayoutPlaceholder')}/></label>}
        {error && <p className="room-admin-error" role="alert">{error}</p>}
        <div className="payment-review-actions">
          <button type="button" className={decision.status === 'rejected' ? 'staff-danger-button' : 'primary-button'} disabled={busy || (decision.status === 'approved' && !confirmChecked) || ((decision.status === 'rejected' || decision.status === 'needs_info') && decisionReason.trim().length < 3) || (decision.status === 'paid' && decisionReference.trim().length < 3)} onClick={() => void submitDecision()}>{busy ? t('adminPaySaving') : decision.status === 'approved' ? t('adminPayConfirmApproval') : decision.status === 'rejected' ? t('adminPayConfirmDisapproval') : t('adminPayConfirm')}</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setDecision(null)}>{t('adminPayCancel')}</button>
        </div>
      </aside>
    </div>}
  </section>;
}
