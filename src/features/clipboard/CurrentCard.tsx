import { useCallback, useState } from 'react';
import { useApp, downloadBlob } from '../../app/AppProvider';
import { ProfileType } from '../../core/types';
import { formatSize, formatTime } from '../../lib/format';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Spinner';
import { useObjectUrl } from '../../ui/useObjectUrl';

export function CurrentCard() {
  const { state, t, actions } = useApp();
  const profile = state.profile;
  const [fullText, setFullText] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const isImage = profile?.type === ProfileType.Image && profile.hasData;
  const imageKey = isImage && profile ? `${profile.type}:${profile.hash}` : null;

  const loader = useCallback(async (): Promise<Blob | null> => {
    if (!isImage) return null;
    return actions.loadProfileBlob();
  }, [actions, isImage]);

  const image = useObjectUrl(isImage ? loader : null, imageKey);

  if (!profile) {
    return (
      <section className="card" aria-label={t('current.title')}>
        <header className="card__head">
          <h2>{t('current.title')}</h2>
        </header>
        <div className="card__body">
          <p className="muted">{t('current.empty')}</p>
        </div>
      </section>
    );
  }

  const typeLabel =
    profile.type === ProfileType.Image ? t('history.image')
      : profile.type === ProfileType.File ? t('history.file')
      : t('history.text');

  const copyCurrent = async () => {
    const record = {
      hash: profile.hash,
      type: profile.type,
      text: profile.text,
      title: null,
      tags: null,
      createTime: profile.syncedAt ?? new Date().toISOString(),
      lastModified: profile.syncedAt ?? new Date().toISOString(),
      lastAccessed: profile.syncedAt ?? new Date().toISOString(),
      starred: false,
      pinned: false,
      size: profile.size ?? 0,
      hasData: profile.hasData,
      version: 0,
      isDeleted: false,
    };
    await actions.copyRecord(record);
  };

  const loadFull = async () => {
    setLoadingFull(true);
    try {
      const blob = await actions.loadProfileBlob();
      setFullText(blob ? await blob.text() : '');
    } finally {
      setLoadingFull(false);
    }
  };

  const downloadCurrent = async () => {
    const blob = await actions.loadProfileBlob();
    if (blob) downloadBlob(blob, profile.text || `${profile.hash.slice(0, 8)}.bin`);
  };

  return (
    <section className="card" aria-label={t('current.title')}>
      <header className="card__head">
        <h2>{t('current.title')}</h2>
        <span className="badge">{typeLabel}</span>
      </header>

      <div className="card__body current">
        {profile.type === ProfileType.Text ? (
          <>
            <pre className={`current__text${expanded ? '' : ' current__text--clamped'}`}>
              {fullText ?? profile.text ?? ''}
            </pre>
            {(fullText ?? profile.text ?? '').length > 240 ? (
              <button type="button" className="link current__more" onClick={() => setExpanded((v) => !v)}>
                {expanded ? t('current.collapse') : t('current.expand')}
              </button>
            ) : null}
          </>
        ) : null}

        {isImage ? (
          <div className="current__image">
            {image.loading ? <Spinner /> : null}
            {image.url ? (
              <img src={image.url} alt={t('a11y.currentProfile')} onClick={() => actions.openLightbox(toRecord(profile))} />
            ) : null}
            {image.error ? <p className="muted">{t('current.empty')}</p> : null}
          </div>
        ) : null}

        {profile.type === ProfileType.File && profile.hasData ? (
          <p className="current__filename">
            <Icon name="file" /> {profile.text || profile.dataName}
          </p>
        ) : null}

        <dl className="meta">
          <div>
            <dt>{t('current.hash')}</dt>
            <dd title={profile.hash}>{profile.hash.slice(0, 16)}…</dd>
          </div>
          <div>
            <dt>{t('current.size')}</dt>
            <dd>{formatSize(profile.size)}</dd>
          </div>
          <div>
            <dt>{t('current.syncedAt')}</dt>
            <dd>{formatTime(profile.syncedAt)}</dd>
          </div>
        </dl>
      </div>

      <footer className="card__foot">
        <Button variant="primary" size="sm" onClick={() => void copyCurrent()}>
          {profile.type === ProfileType.Image ? t('current.copyImage') : t('current.copy')}
        </Button>
        {profile.type === ProfileType.Text && profile.hasData && !fullText ? (
          <Button size="sm" onClick={() => void loadFull()} disabled={loadingFull}>
            {loadingFull ? <Spinner /> : t('current.loadFull')}
          </Button>
        ) : null}
        {profile.hasData && profile.type !== ProfileType.Text ? (
          <Button size="sm" onClick={() => void downloadCurrent()}>
            {t('current.download')}
          </Button>
        ) : null}
      </footer>
    </section>
  );
}

function toRecord(profile: {
  type: number; hash: string; text: string; hasData: boolean; size: number | null; syncedAt: string | null;
}) {
  const now = profile.syncedAt ?? new Date().toISOString();
  return {
    hash: profile.hash,
    type: profile.type as 0 | 1 | 2 | 3,
    text: profile.text,
    title: null,
    tags: null,
    createTime: now,
    lastModified: now,
    lastAccessed: now,
    starred: false,
    pinned: false,
    size: profile.size ?? 0,
    hasData: profile.hasData,
    version: 0,
    isDeleted: false,
  };
}
