export const CONTENT_KINDS = ['banner', 'news', 'prize', 'notice'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export type ContentInput = {
  kind: ContentKind;
  title: string;
  body: string;
  imageMediaId: string | null;
  linkUrl: string | null;
  enabled: boolean;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
};

export type ContentRow = {
  id: string;
  kind: ContentKind;
  title: string;
  body: string;
  image_media_id: string | null;
  link_url: string | null;
  enabled: number;
  sort_order: number;
  starts_at: string | null;
  ends_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export function cleanContentText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLength);
}

export function normalizeContentLink(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^t\.me\//i.test(trimmed) ? `https://${trimmed}` : trimmed;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:') return undefined;
    if (url.hostname.toLowerCase() === 't.me' || url.hostname.toLowerCase().endsWith('.t.me')) {
      return url.toString();
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

function normalizeDate(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return undefined;
  return new Date(timestamp).toISOString();
}

export function parseContentInput(value: unknown): { ok: true; input: ContentInput } | { ok: false; error: string } {
  if (!value || typeof value !== 'object') return { ok: false, error: 'Content details are invalid.' };
  const raw = value as Record<string, unknown>;
  if (typeof raw.kind !== 'string' || !CONTENT_KINDS.includes(raw.kind as ContentKind)) {
    return { ok: false, error: 'Choose a valid content type.' };
  }
  const title = cleanContentText(raw.title, 120);
  if (title.length < 2) return { ok: false, error: 'Add a title of at least two characters.' };
  const body = cleanContentText(raw.body, 2000);
  if (raw.kind === 'news' && body.length < 2) return { ok: false, error: 'Add the news text.' };
  if (raw.kind === 'prize' && body.length < 2) return { ok: false, error: 'Describe the prize.' };
  if (raw.kind === 'notice' && body.length < 2) return { ok: false, error: 'Add the leaderboard notice.' };
  const imageMediaId = typeof raw.imageMediaId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(raw.imageMediaId) ? raw.imageMediaId : null;
  const linkUrl = normalizeContentLink(raw.linkUrl);
  if (linkUrl === undefined) return { ok: false, error: 'Links must start with https:// or t.me/.' };
  const startsAt = normalizeDate(raw.startsAt);
  if (startsAt === undefined) return { ok: false, error: 'The start date is invalid.' };
  const endsAt = normalizeDate(raw.endsAt);
  if (endsAt === undefined) return { ok: false, error: 'The end date is invalid.' };
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    return { ok: false, error: 'The end date must be after the start date.' };
  }
  const sortOrder = Number.isSafeInteger(raw.sortOrder) ? Math.max(-100000, Math.min(100000, raw.sortOrder as number)) : 0;
  return {
    ok: true,
    input: {
      kind: raw.kind as ContentKind,
      title,
      body,
      imageMediaId,
      linkUrl,
      enabled: raw.enabled !== false,
      sortOrder,
      startsAt,
      endsAt,
    },
  };
}

export function contentView(row: ContentRow) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    imageMediaId: row.image_media_id,
    imageUrl: row.image_media_id ? `/api/media/${row.image_media_id}` : null,
    linkUrl: row.link_url,
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}
