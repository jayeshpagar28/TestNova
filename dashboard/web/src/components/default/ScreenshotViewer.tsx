import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, X } from 'lucide-react';
import { screenshotUrl } from '../../data/module-reports';

export interface Shots {
  /** what the screenshots belong to, e.g. a defect id and title */
  title: string;
  paths: string[];
  index: number;
}

const fileName = (path: string) => path.split('/').pop() ?? path;

/** Every screenshot of a defect or test case, one at a time. Arrow keys move, Escape closes. */
export function ScreenshotViewer({ shots, onClose }: { shots: Shots; onClose: () => void }) {
  const [index, setIndex] = useState(shots.index);
  const [failed, setFailed] = useState<string | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  const count = shots.paths.length;
  const path = shots.paths[index];
  const url = screenshotUrl(path);
  const move = (by: number) => setIndex((i) => (i + by + count) % count);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => before?.focus();
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft') move(-1);
      if (e.key === 'ArrowRight') move(1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const round = 'grid size-8 shrink-0 place-items-center rounded-full border border-line text-ink-2 hover:text-ink';
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Screenshots of ${shots.title}`} onClick={(e) => e.stopPropagation()} className="flex max-h-full w-[min(1100px,100%)] flex-col gap-3 rounded-[22px] border border-line-2 bg-panel p-4">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[13px] text-ink">{shots.title}</p>
          <span className="shrink-0 text-[12px] tabular-nums text-ink-3" aria-live="polite">{index + 1} of {count}</span>
          <a href={url} target="_blank" rel="noreferrer" aria-label="Open the screenshot in a new tab" className={round}><ExternalLink size={14} /></a>
          <button ref={close} onClick={onClose} aria-label="Close" className={round}><X size={14} /></button>
        </div>
        <div className="flex min-h-0 flex-1 items-center gap-2">
          {count > 1 && <button onClick={() => move(-1)} aria-label="Previous screenshot" className={round}><ChevronLeft size={15} /></button>}
          <div className="flex min-h-0 min-w-0 flex-1 justify-center overflow-auto">
            {failed === path ? (
              <p className="flex items-center gap-2 py-16 text-[13px] text-ink-3"><ImageOff size={15} /> This screenshot could not be loaded.</p>
            ) : (
              <img key={path} src={url} alt={`${shots.title}: ${fileName(path)}`} onError={() => setFailed(path)} className="max-h-[75vh] max-w-full rounded-xl object-contain" />
            )}
          </div>
          {count > 1 && <button onClick={() => move(1)} aria-label="Next screenshot" className={round}><ChevronRight size={15} /></button>}
        </div>
        <p className="truncate text-[11.5px] text-ink-3">{fileName(path)}</p>
      </div>
    </div>,
    document.body,
  );
}

/** Thumbnails of the screenshots; clicking one opens the viewer on it. */
export function Thumbnails({ title, paths, onOpen }: { title: string; paths: string[]; onOpen: (shots: Shots) => void }) {
  if (!paths.length) return <p className="text-[11.5px] text-ink-3">No screenshot recorded.</p>;
  return (
    <ul className="flex flex-wrap gap-2">
      {paths.map((path, index) => (
        <li key={path}>
          <button onClick={() => onOpen({ title, paths, index })} aria-label={`View screenshot ${index + 1} of ${paths.length}: ${fileName(path)}`} className="block h-16 w-24 overflow-hidden rounded-lg border border-line bg-white/[0.03] transition hover:border-lilac/60">
            <img src={screenshotUrl(path)} alt="" loading="lazy" className="size-full object-cover" />
          </button>
        </li>
      ))}
    </ul>
  );
}
