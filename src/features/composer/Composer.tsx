import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { useApp } from '../../app/AppProvider';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Spinner';

export function Composer() {
  const { t, actions } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await actions.sendText(text);
      setText('');
    } finally {
      setBusy(false);
    }
  };

  const sendFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    setHint(files.length > 1 ? `${files.length} files` : files[0].name);
    try {
      await actions.sendFiles(files);
    } finally {
      setBusy(false);
      setHint(null);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length) {
      event.preventDefault();
      void sendFiles(files);
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    void sendFiles(Array.from(event.dataTransfer.files ?? []));
  };

  return (
    <section className="card composer" aria-label={t('composer.title')}>
      <header className="card__head">
        <h2>{t('composer.title')}</h2>
        <span className="card__hint">{t('composer.hint')}</span>
      </header>

      <textarea
        className="composer__input"
        value={text}
        placeholder={t('composer.placeholder')}
        onChange={(event) => setText(event.target.value)}
        onPaste={onPaste}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void send();
          }
        }}
        rows={5}
        spellCheck={false}
        aria-label={t('composer.placeholder')}
        data-testid="composer-input"
      />

      <div
        className={`dropzone${dragOver ? ' dropzone--over' : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {hint ? (
          <span className="dropzone__busy">
            <Spinner /> {hint}
          </span>
        ) : (
          <>
            {t('composer.drop')}{' '}
            <button type="button" className="link" onClick={() => inputRef.current?.click()}>
              {t('composer.pick')}
            </button>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void sendFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
      </div>

      <footer className="card__foot">
        <Button
          variant="primary"
          onClick={() => void send()}
          disabled={busy || !text.trim()}
          data-testid="composer-send"
        >
          <Icon name="text" /> {t('composer.send')}
        </Button>
        <Button variant="ghost" onClick={() => setText('')} disabled={!text}>
          {t('composer.clear')}
        </Button>
        <span className="grow" />
        <span className="card__hint">{text.length ? `${text.length} chars` : ''}</span>
      </footer>
    </section>
  );
}
