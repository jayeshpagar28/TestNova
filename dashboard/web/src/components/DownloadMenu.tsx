/** The "Download Report" button of a module page, with its reports in sections. Both plans use it. */
import { useEffect, useRef, useState } from 'react';
import { Download, type LucideIcon } from 'lucide-react';

export interface DownloadSection {
  heading: string;
  items: { href: string; label: string; icon: LucideIcon }[];
  /** shown instead of the links when there is nothing to download */
  empty: string;
}

export function DownloadMenu({ sections, label = 'Download Report' }: { sections: DownloadSection[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const ready = sections.some((s) => s.items.length);
  return (
    <div ref={box} className="relative">
      <button
        disabled={!ready}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={ready ? undefined : sections.map((s) => s.empty).join(' ')}
        className="flex h-10 items-center gap-2 rounded-full border border-line-2 px-4 text-[13px] text-ink transition hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Download size={14} aria-hidden /> {label}
      </button>
      {open && ready && (
        <div className="absolute right-0 z-30 mt-2 w-[290px] max-w-[calc(100vw-2rem)] rounded-2xl border border-line-2 bg-raised p-1.5 shadow-2xl">
          {sections.map((s, i) => (
            <div key={s.heading} className={i ? 'mt-1 border-t border-line pt-1' : ''}>
              <p className="px-3 py-1.5 text-[11px] text-ink-3">{s.heading}</p>
              {s.items.map(({ href, label: text, icon: Icon }) => (
                <a key={href} href={href} onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[12.5px] text-ink hover:bg-white/[0.07]">
                  <Icon size={14} className="text-ink-2" aria-hidden /> {text}
                </a>
              ))}
              {!s.items.length && <p className="px-3 pb-1.5 text-[11.5px] text-ink-3">{s.empty}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
