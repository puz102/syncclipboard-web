import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../../app/AppProvider';
import { Icon } from '../../ui/Icon';
import { useObjectUrl } from '../../ui/useObjectUrl';

export function Lightbox() {
  const { state, t, actions } = useApp();
  const record = state.lightbox;
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);

  const loader = () => (record ? actions.loadBlobUrl(record) : Promise.resolve(null));
  const image = useObjectUrl(record ? loader : null, record ? `${record.type}:${record.hash}` : null);

  useEffect(() => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }, [record?.hash]);

  useEffect(() => {
    if (!record) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') actions.openLightbox(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions, record]);

  if (!record) return null;

  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={t('detail.title')}>
      <div className="lightbox__bar">
        <span className="lightbox__hint">{t('lightbox.hint')}</span>
        <button type="button" className="icon-btn" onClick={() => setZoom((z) => Math.max(0.2, z - 0.2))} aria-label="zoom out">
          −
        </button>
        <span className="lightbox__zoom">{Math.round(zoom * 100)}%</span>
        <button type="button" className="icon-btn" onClick={() => setZoom((z) => Math.min(6, z + 0.2))} aria-label="zoom in">
          +
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => {
            setZoom(1);
            setOffset({ x: 0, y: 0 });
          }}
          aria-label="reset"
        >
          <Icon name="refresh" />
        </button>
        <button type="button" className="icon-btn" onClick={() => actions.openLightbox(null)} aria-label={t('lightbox.close')}>
          <Icon name="close" />
        </button>
      </div>

      <div
        className="lightbox__stage"
        onWheel={(event) => {
          event.preventDefault();
          setZoom((z) => Math.min(6, Math.max(0.2, z - event.deltaY * 0.001)));
        }}
        onPointerDown={(event) => {
          drag.current = { x: event.clientX - offset.x, y: event.clientY - offset.y };
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          setOffset({ x: event.clientX - drag.current.x, y: event.clientY - drag.current.y });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerLeave={() => {
          drag.current = null;
        }}
      >
        {image.url ? (
          <img
            src={image.url}
            alt=""
            draggable={false}
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }}
          />
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
