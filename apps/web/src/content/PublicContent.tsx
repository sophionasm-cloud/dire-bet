import { useEffect, useState } from 'react';
import type { TranslationKey } from '../i18n';

export type ContentKind = 'banner' | 'news' | 'prize' | 'notice';
type ContentItem = {
  id: string;
  kind: ContentKind;
  title: string;
  body: string;
  imageUrl: string | null;
  linkUrl: string | null;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
};

type Props = {
  kind: ContentKind;
  t: (key: TranslationKey) => string;
  className?: string;
};

function safeLink(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    return url.toString();
  } catch { return null; }
}

export default function PublicContent({ kind, t, className = '' }: Props) {
  const [items, setItems] = useState<ContentItem[]>([]);

  useEffect(() => {
    let live = true;
    fetch(`/api/content?kind=${kind}`)
      .then(async (response) => {
        const body = await response.json() as { items?: ContentItem[] };
        if (response.ok && live) setItems(body.items || []);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [kind]);

  if (items.length === 0) return null;

  if (kind === 'banner') {
    return <section className={`public-content public-banners ${className}`.trim()} aria-label={t('contentBanners')}>
      <div className="public-banner-track">
        {items.map((item) => {
          const link = safeLink(item.linkUrl);
          return <article className="public-banner-card" key={item.id}>
            {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" decoding="async"/>}
            <div className="public-banner-copy">
              <strong>{item.title}</strong>
              {item.body && <p>{item.body}</p>}
              {link && <a href={link} target="_blank" rel="noreferrer">{t('contentOpenLink')}</a>}
            </div>
          </article>;
        })}
      </div>
    </section>;
  }

  if (kind === 'news') {
    return <section className={`public-content public-news ${className}`.trim()} aria-label={t('contentNews')}>
      <div className="home-section-head"><div><span className="home-eyebrow">{t('contentLatest')}</span><h2>{t('contentNews')}</h2></div></div>
      <div className="public-news-list">
        {items.map((item) => {
          const link = safeLink(item.linkUrl);
          return <article className="public-news-row" key={item.id}>
            {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" decoding="async"/>}
            <div><strong>{item.title}</strong><p>{item.body}</p>{link && <a href={link} target="_blank" rel="noreferrer">{t('contentReadMore')}</a>}</div>
          </article>;
        })}
      </div>
    </section>;
  }

  if (kind === 'prize') {
    return <section className={`public-content public-prizes ${className}`.trim()} aria-label={t('contentPrizes')}>
      <div className="home-section-head"><div><span className="home-eyebrow">{t('contentPrizes')}</span><h2>{t('contentPrizeBoard')}</h2></div></div>
      <div className="public-prize-grid">
        {items.map((item) => {
          const link = safeLink(item.linkUrl);
          return <article className="public-prize-card" key={item.id}>
            {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" decoding="async"/>}
            <strong>{item.title}</strong>
            <p>{item.body}</p>
            {link && <a href={link} target="_blank" rel="noreferrer">{t('contentOpenLink')}</a>}
          </article>;
        })}
      </div>
    </section>;
  }

  return <section className={`public-content public-notice ${className}`.trim()} aria-label={t('contentNotice')}>
    {items.map((item) => {
      const link = safeLink(item.linkUrl);
      return <article className="public-notice-card" key={item.id}>
        <span className="public-notice-mark" aria-hidden="true">📣</span>
        <div><strong>{item.title}</strong>{item.body && <p>{item.body}</p>}{link && <a href={link} target="_blank" rel="noreferrer">{t('contentOpenLink')}</a>}</div>
      </article>;
    })}
  </section>;
}
