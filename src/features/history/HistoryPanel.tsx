import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../../app/AppProvider';
import { ProfileType, TypeFilter, type HistoryRecord } from '../../core/types';
import { formatSize, formatTime, truncate } from '../../lib/format';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Spinner';
import { useObjectUrl } from '../../ui/useObjectUrl';

const TYPE_FILTERS = [
  { key: 'all', label: 'history.all', types: TypeFilter.All, starred: null as boolean | null },
  { key: 'text', label: 'history.text', types: TypeFilter.Text, starred: null as boolean | null },
  { key: 'image', label: 'history.image', types: TypeFilter.Image, starred: null as boolean | null },
  { key: 'file', label: 'history.file', types: TypeFilter.File, starred: null as boolean | null },
  { key: 'starred', label: 'history.starred', types: TypeFilter.All, starred: true as boolean | null },
];

export function HistoryPanel() {
  const { state, t, actions } = useApp();
  const [search, setSearch] = useState(state.filter.searchText);
  const [activeChip, setActiveChip] = useState('all');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (search !== state.filter.searchText) actions.setFilter({ searchText: search });
    }, 260);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const selectChip = (chip: (typeof TYPE_FILTERS)[number]) => {
    setActiveChip(chip.key);
    actions.setFilter({ types: chip.types, starred: chip.starred });
  };

  if (!state.serverCaps.history) {
    return (
      <div className="history__state history__state--notice">
        <Icon name="alert" size={15} />
        <div>
          <p className="history__notice-title">{t('history.unsupported')}</p>
          <p className="muted">{t('history.unsupportedHint')}</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="search">
        <Icon name="search" size={14} className="search__icon" />
        <input
          id="history-search"
          type="search"
          className="search__input"
          value={search}
          placeholder={t('history.searchPlaceholder')}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={t('history.searchPlaceholder')}
        />
      </div>

      <div className="chips" role="tablist">
        {TYPE_FILTERS.map((chip) => (
          <button
            key={chip.key}
            type="button"
            role="tab"
            aria-selected={activeChip === chip.key}
            className={`chip${activeChip === chip.key ? ' chip--on' : ''}`}
            onClick={() => selectChip(chip)}
          >
            {t(chip.label as never)}
          </button>
        ))}
      </div>

      {state.tags.length > 0 ? (
        <div className="tagbar">
          {state.tags.slice(0, 12).map((tag) => {
            const active = Boolean(state.filter.tags?.includes(tag));
            return (
              <button
                key={tag}
                type="button"
                className={`tag${active ? ' tag--on' : ''}`}
                onClick={() => {
                  const next = active
                    ? (state.filter.tags ?? []).filter((item) => item !== tag)
                    : [...(state.filter.tags ?? []), tag];
                  actions.setFilter({ tags: next.length ? next : null });
                }}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="list-head">
        <span>{t('history.count', { count: state.records.length })}</span>
        {state.selection.length > 0 ? (
          <button type="button" className="link" onClick={actions.clearSelection}>
            {t('bulk.selected', { count: state.selection.length })}
          </button>
        ) : null}
      </div>

      <div className="history" role="list">
        {state.loadingHistory && state.records.length === 0 ? (
          <div className="history__state">
            <Spinner /> {t('history.loading')}
          </div>
        ) : null}

        {!state.loadingHistory && state.records.length === 0 ? (
          <p className="history__state muted">{t('history.empty')}</p>
        ) : null}

        {state.records.map((record) => (
          <HistoryItem key={`${record.type}:${record.hash}`} record={record} />
        ))}

        {state.hasMore ? (
          <Button variant="ghost" block onClick={() => void actions.loadMore()} disabled={state.loadingHistory}>
            {state.loadingHistory ? <Spinner /> : t('history.more')}
          </Button>
        ) : null}
      </div>

      {state.selection.length > 0 ? <BulkBar /> : null}
    </>
  );
}

const HistoryItem = memo(function HistoryItem({ record }: { record: HistoryRecord }) {
  const { state, t, actions } = useApp();
  const isSelected = state.selectedHash === record.hash;
  const inBulk = state.selection.includes(record.hash);
  const isImage = record.type === ProfileType.Image && record.hasData && state.settings.showImages;

  const loader = useCallback(() => actions.loadBlobUrl(record), [actions, record]);
  const image = useObjectUrl(isImage ? loader : null, isImage ? `${record.type}:${record.hash}` : null);

  const label =
    record.type === ProfileType.Image ? t('history.image')
      : record.type === ProfileType.File ? t('history.file')
      : t('history.text');

  return (
    <div
      role="listitem"
      className={`item${isSelected ? ' item--sel' : ''}${inBulk ? ' item--bulk' : ''}`}
      onClick={() => actions.selectOne(record.hash)}
      onDoubleClick={() => void actions.setCurrent(record)}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter') actions.selectOne(record.hash);
      }}
    >
      <div className="item__top">
        <input
          type="checkbox"
          className="item__check"
          checked={inBulk}
          onClick={(event) => event.stopPropagation()}
          onChange={() => actions.toggleSelect(record.hash)}
          aria-label={t('item.select')}
        />
        <span className={`item__type item__type--${record.type}`}>{label}</span>
        {record.pinned ? <Icon name="pin" size={12} className="item__flag" /> : null}
        {record.starred ? <Icon name="star" size={12} filled className="item__star" /> : null}
        <span className="item__time">{formatTime(record.lastAccessed || record.createTime)}</span>
      </div>

      {isImage ? (
        <div className="item__thumb">
          {image.url ? <img src={image.url} alt="" loading="lazy" /> : <div className="item__thumb-ph" />}
        </div>
      ) : (
        <div className="item__text">
          {truncate(record.title || record.text || '（空）', 120)}
        </div>
      )}

      <div className="item__sub">
        <span>{formatSize(record.size)}</span>
        <span className="grow" />
        <button
          type="button"
          className="item__copy"
          title={t('item.copy')}
          aria-label={t('item.copy')}
          onClick={(event) => {
            event.stopPropagation();
            void actions.copyRecord(record);
          }}
        >
          <Icon name="copy" size={13} />
        </button>
        <button
          type="button"
          className="item__copy"
          title={t('item.download')}
          aria-label={t('item.download')}
          onClick={(event) => {
            event.stopPropagation();
            void actions.downloadRecord(record);
          }}
        >
          <Icon name="download" size={13} />
        </button>
      </div>
    </div>
  );
});

function BulkBar() {
  const { state, t, actions } = useApp();
  const [tagInput, setTagInput] = useState('');
  return (
    <div className="bulkbar">
      <span>{t('bulk.selected', { count: state.selection.length })}</span>
      <span className="grow" />
      <Button size="sm" variant="ghost" onClick={actions.clearSelection}>
        {t('bulk.clear')}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => void actions.bulkDelete()}>
        <Icon name="trash" /> {t('bulk.delete')}
      </Button>
      <input
        className="bulkbar__input"
        value={tagInput}
        placeholder={t('bulk.tag')}
        onChange={(event) => setTagInput(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && tagInput.trim()) {
            void actions.bulkTag(tagInput.split(',').map((tag) => tag.trim()).filter(Boolean));
            setTagInput('');
          }
        }}
      />
    </div>
  );
}
