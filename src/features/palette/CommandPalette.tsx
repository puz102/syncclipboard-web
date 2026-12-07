import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../app/AppProvider';
import { ProfileType } from '../../core/types';
import { truncate } from '../../lib/format';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';

interface Entry {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette() {
  const { state, t, actions } = useApp();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const open = state.dialog === 'palette';

  const commands: Entry[] = useMemo(
    () => [
      { id: 'refresh', label: t('nav.refresh'), hint: 'R', run: () => void actions.refresh() },
      { id: 'settings', label: t('nav.settings'), run: () => actions.openDialog('settings') },
      {
        id: 'theme',
        label: t('nav.theme'),
        run: () =>
          actions.updateSettings({
            theme: document.documentElement.dataset.theme === 'light' ? 'dark' : 'light',
          }),
      },
      { id: 'flush', label: t('settings.flushNow'), run: () => void actions.flushQueue() },
      { id: 'logout', label: t('nav.logout'), run: () => void actions.logout() },
    ],
    [actions, t],
  );

  const historyEntries: Entry[] = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return state.records
      .filter((record) => {
        if (!keyword) return true;
        return (record.text || '').toLowerCase().includes(keyword)
          || (record.title || '').toLowerCase().includes(keyword)
          || (record.tags ?? []).some((tag) => tag.toLowerCase().includes(keyword));
      })
      .slice(0, 8)
      .map((record) => ({
        id: `h-${record.type}-${record.hash}`,
        label: truncate(record.title || record.text || record.hash, 70),
        hint:
          record.type === ProfileType.Image ? t('history.image')
            : record.type === ProfileType.File ? t('history.file')
            : t('history.text'),
        run: () => {
          actions.selectOne(record.hash);
          void actions.setCurrent(record);
        },
      }));
  }, [actions, query, state.records, t]);

  const filteredCommands = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return commands;
    return commands.filter((entry) => entry.label.toLowerCase().includes(keyword));
  }, [commands, query]);

  const entries = [...filteredCommands, ...historyEntries];

  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
    }
  }, [open]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  const run = (entry: Entry | undefined) => {
    if (!entry) return;
    entry.run();
    if (entry.id !== 'settings') actions.openDialog('none');
  };

  return (
    <Dialog open={open} title={t('nav.palette')} onClose={() => actions.openDialog('none')} size="lg">
      <div className="palette">
        <div className="palette__search">
          <Icon name="search" size={16} />
          <input
            data-autofocus
            value={query}
            placeholder={t('palette.placeholder')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setCursor((value) => Math.min(value + 1, entries.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setCursor((value) => Math.max(value - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(entries[cursor]);
              }
            }}
            aria-label={t('palette.placeholder')}
          />
        </div>

        <div className="palette__list" ref={listRef}>
          {entries.length === 0 ? <p className="muted palette__empty">{t('palette.empty')}</p> : null}

          {filteredCommands.length > 0 ? (
            <p className="palette__group">{t('palette.actions')}</p>
          ) : null}
          {filteredCommands.map((entry, index) => (
            <button
              key={entry.id}
              type="button"
              className={`palette__item${cursor === index ? ' palette__item--on' : ''}`}
              onMouseEnter={() => setCursor(index)}
              onClick={() => run(entry)}
            >
              <span>{entry.label}</span>
              {entry.hint ? <kbd>{entry.hint}</kbd> : null}
            </button>
          ))}

          {historyEntries.length > 0 ? <p className="palette__group">{t('palette.history')}</p> : null}
          {historyEntries.map((entry, index) => {
            const position = filteredCommands.length + index;
            return (
              <button
                key={entry.id}
                type="button"
                className={`palette__item${cursor === position ? ' palette__item--on' : ''}`}
                onMouseEnter={() => setCursor(position)}
                onClick={() => run(entry)}
              >
                <span className="palette__label">{entry.label}</span>
                {entry.hint ? <kbd>{entry.hint}</kbd> : null}
              </button>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
