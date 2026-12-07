import { useCallback, useState } from 'react';
import { useApp } from '../../app/AppProvider';
import { ProfileType } from '../../core/types';
import { formatSize, formatTime } from '../../lib/format';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { useObjectUrl } from '../../ui/useObjectUrl';

export function HistoryDetail() {
  const { state, t, actions } = useApp();
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const record = state.records.find((item) => item.hash === state.selectedHash) ?? null;

  const isImage = record?.type === ProfileType.Image && record.hasData;
  const loader = useCallback(() => (record ? actions.loadBlobUrl(record) : Promise.resolve(null)), [actions, record]);
  const image = useObjectUrl(isImage ? loader : null, isImage && record ? `${record.type}:${record.hash}` : null);

  if (!record) return null;

  const typeLabel =
    record.type === ProfileType.Image ? t('history.image')
      : record.type === ProfileType.File ? t('history.file')
      : t('history.text');

  return (
    <section className="card detail" aria-label={t('detail.title')}>
      <header className="card__head">
        <h2>{typeLabel} · {record.title || record.hash.slice(0, 10)}</h2>
        <Button size="sm" variant="ghost" onClick={() => actions.selectOne(null)}>
          <Icon name="close" />
        </Button>
      </header>

      <div className="card__body detail__body">
        {record.type === ProfileType.Text ? <pre className="detail__text">{record.text}</pre> : null}

        {isImage && image.url ? (
          <img
            className="detail__image"
            src={image.url}
            alt=""
            onClick={() => actions.openLightbox(record)}
          />
        ) : null}

        {record.type === ProfileType.File && record.hasData ? (
          <p className="detail__file">
            <Icon name="file" /> {record.text || '—'}
          </p>
        ) : null}

        <dl className="meta">
          <div>
            <dt>{t('detail.created')}</dt>
            <dd>{formatTime(record.createTime)}</dd>
          </div>
          <div>
            <dt>{t('detail.accessed')}</dt>
            <dd>{formatTime(record.lastAccessed)}</dd>
          </div>
          <div>
            <dt>{t('detail.size')}</dt>
            <dd>{formatSize(record.size)}</dd>
          </div>
          <div>
            <dt>{t('detail.version')}</dt>
            <dd>{record.version}</dd>
          </div>
          <div>
            <dt>{t('detail.hash')}</dt>
            <dd title={record.hash}>{record.hash.slice(0, 16)}…</dd>
          </div>
        </dl>

        {record.tags?.length ? (
          <div className="tagbar">
            {record.tags.map((tag) => (
              <span key={tag} className="tag">#{tag}</span>
            ))}
          </div>
        ) : null}

        {tagDraft !== null ? (
          <input
            className="field__input"
            autoFocus
            value={tagDraft}
            placeholder="tag1, tag2"
            onChange={(event) => setTagDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                void actions.addTag(record, tagDraft.split(',').map((tag) => tag.trim()).filter(Boolean));
                setTagDraft(null);
              }
              if (event.key === 'Escape') setTagDraft(null);
            }}
          />
        ) : null}
      </div>

      <footer className="card__foot">
        <Button variant="primary" size="sm" onClick={() => void actions.setCurrent(record)}>
          {t('item.setCurrent')}
        </Button>
        <Button size="sm" onClick={() => void actions.copyRecord(record)}>
          {t('item.copy')}
        </Button>
        {record.hasData ? (
          <Button size="sm" onClick={() => void actions.downloadRecord(record)}>
            <Icon name="download" /> {t('item.download')}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => void actions.toggleStar(record)}>
          <Icon name="star" filled={record.starred} /> {record.starred ? t('item.unstar') : t('item.star')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void actions.togglePin(record)}>
          <Icon name="pin" /> {record.pinned ? t('item.unpin') : t('item.pin')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setTagDraft('')}>
          <Icon name="tag" /> {t('item.tag')}
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            if (!state.settings.confirmDelete || window.confirm(t('settings.confirmDelete'))) {
              void actions.deleteRecord(record);
            }
          }}
        >
          <Icon name="trash" /> {t('item.delete')}
        </Button>
      </footer>
    </section>
  );
}
