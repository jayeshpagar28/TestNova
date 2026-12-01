/**
 * Execution History (Pro plan): every full regression of the project, newest first, and the one
 * selected. Only regressions are listed; a module run on its own or by the AI Pipeline is not.
 */
import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, ArrowRight, FileSpreadsheet, FileText, Menu, ScrollText } from 'lucide-react';
import { api, reportUrl, subscribeRuns, type HistoryEntry, type HistoryStatus } from '../../data/api';
import { EASE_OUT } from '../../theme';
import { clock, dateTimeMs } from '../../lib/format';
import { goDashboard, goHistory, goReport, goRegression } from '../../lib/router';
import { Card, CardTitle } from '../Card';
import { ProjectName } from '../ProjectName';
import { ThemeToggle } from '../ThemeToggle';
import { RunBadge } from '../module/StatusBadge';

const STATUS: Record<HistoryStatus, { label: string; color: string }> = {
  completed: { label: 'Completed', color: 'var(--color-passed)' },
  failed: { label: 'Failed', color: 'var(--color-failed)' },
  'in-progress': { label: 'In Progress', color: 'var(--color-electric)' },
  partial: { label: 'Partially Completed', color: 'var(--color-blocked)' },
};

function Badge({ status }: { status: HistoryStatus }) {
  const { label, color } = STATUS[status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-ink">
      <span className="size-1.5 rounded-full" style={{ background: color }} aria-hidden />
      {label}
    </span>
  );
}

const COLUMNS = ['Execution ID', 'Date and time', 'Status', 'Total', 'Passed', 'Failed', 'Skipped', 'Duration', 'Defects'];

function List({ entries, selected }: { entries: HistoryEntry[]; selected: string }) {
  return (
    <Card delay={0.1} className="p-5" label="Regression executions">
      <CardTitle right={<span className="text-[12px] text-ink-3">{entries.length}</span>}>Regression executions</CardTitle>
      <div className="mt-3 max-h-[420px] overflow-auto">
        <table className="w-full min-w-[860px] text-left text-[12.5px]">
          <thead className="sticky top-0 bg-card text-[11px] uppercase tracking-[0.06em] text-ink-3">
            <tr>{COLUMNS.map((c) => <th key={c} scope="col" className="border-b border-line py-2 pr-3 font-normal">{c}</th>)}</tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} onClick={() => goHistory(e.id)} className={`cursor-pointer border-b border-line ${e.id === selected ? 'bg-electric/10' : 'hover:bg-white/[0.03]'}`}>
                <th scope="row" className="py-2.5 pl-2 pr-3 text-left font-normal">
                  <button onClick={() => goHistory(e.id)} aria-current={e.id === selected ? 'true' : undefined} className="whitespace-nowrap tabular-nums text-ink hover:underline">{e.id}</button>
                </th>
                <td className="whitespace-nowrap py-2.5 pr-3 text-ink-2">{dateTimeMs(e.startedAt)}</td>
                <td className="py-2.5 pr-3"><Badge status={e.status} /></td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{e.totals.total}</td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{e.totals.passed}</td>
                <td className={`py-2.5 pr-3 tabular-nums ${e.totals.failed ? 'text-bad' : 'text-ink'}`}>{e.totals.failed}</td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{e.totals.skipped}</td>
                <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums text-ink-2">{clock(e.durationMs)}</td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{e.defects.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Downloads({ runId, module }: { runId: string; module: string }) {
  const items = [
    { format: 'pdf' as const, label: 'PDF', name: 'test report (PDF)', icon: FileText },
    { format: 'xlsx' as const, label: 'Excel', name: 'test report (Excel)', icon: FileSpreadsheet },
    { format: 'detailed' as const, label: 'Detailed', name: 'detailed execution report', icon: ScrollText },
  ];
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map(({ format, label, name, icon: Icon }) => (
        <a key={format} href={reportUrl(runId, format)} aria-label={`Download the ${name} of ${module}`} className="flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[11.5px] text-ink-2 hover:text-ink">
          <Icon size={12} aria-hidden /> {label}
        </a>
      ))}
    </div>
  );
}

function Details({ e }: { e: HistoryEntry }) {
  const figures = [['Total', e.totals.total], ['Passed', e.totals.passed], ['Failed', e.totals.failed], ['Skipped', e.totals.skipped], ['Not run', e.totals.notRun]] as const;
  return (
    <Card delay={0.2} className="p-5" label={`Details of ${e.id}`}>
      <CardTitle right={
        <button onClick={() => goRegression(e.id)} className="flex items-center gap-1.5 rounded-full border border-line-2 px-3 py-1.5 text-[12px] text-ink hover:bg-white/[0.06]">
          View test results <ArrowRight size={13} aria-hidden />
        </button>
      }>
        <span className="tabular-nums">{e.id}</span>
      </CardTitle>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-2">
        <Badge status={e.status} />
        <span>Project <span className="text-ink">{e.projectName}</span></span>
        <span>Started <span className="text-ink">{dateTimeMs(e.startedAt)}</span></span>
        {e.endedAt && <span>Finished <span className="text-ink">{dateTimeMs(e.endedAt)}</span></span>}
        <span>Duration <span className="tabular-nums text-ink">{clock(e.durationMs)}</span></span>
        {e.build && <span>Build <span className="text-ink">{e.build}</span></span>}
        {e.device && <span>Browser <span className="text-ink">{e.device}</span></span>}
      </div>
      {e.note && <p className="mt-2 text-[12.5px] text-warn">{e.note}</p>}

      <div className="mt-4 flex flex-wrap gap-x-10 gap-y-3">
        {figures.map(([label, value]) => (
          <div key={label} className="flex flex-col">
            <span className="text-[24px] font-light leading-tight tabular-nums text-ink">{value}</span>
            <span className="text-[11px] text-ink-3">{label}</span>
          </div>
        ))}
      </div>

      <h3 className="mt-5 text-[13.5px] text-ink">Modules and reports</h3>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-[12.5px]">
          <thead className="text-[11px] uppercase tracking-[0.06em] text-ink-3">
            <tr>{['Module', 'Result', 'Total', 'Passed', 'Failed', 'Skipped', 'Not run', 'Reports'].map((c) => <th key={c} scope="col" className="border-b border-line py-2 pr-3 font-normal">{c}</th>)}</tr>
          </thead>
          <tbody>
            {e.modules.map((m) => (
              <tr key={m.moduleId} className="border-b border-line align-top">
                <th scope="row" className="py-2.5 pr-3 text-left font-normal text-ink">
                  {m.name}
                  {m.runId && <span className="block text-[11px] tabular-nums text-ink-3">{m.runId}</span>}
                  {m.error && <span className="block text-[11.5px] text-bad">{m.error}</span>}
                </th>
                <td className="py-2.5 pr-3">
                  {m.status === 'pending' || m.status === 'notrun' ? <span className="text-[12px] text-ink-3">{m.status === 'pending' ? 'Waiting' : 'Not run'}</span> : <RunBadge status={m.status} />}
                </td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{m.counts.total}</td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{m.counts.passed}</td>
                <td className={`py-2.5 pr-3 tabular-nums ${m.counts.failed ? 'text-bad' : 'text-ink'}`}>{m.counts.failed}</td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{m.counts.skipped}</td>
                <td className="py-2.5 pr-3 tabular-nums text-ink">{m.counts.notRun}</td>
                <td className="py-2.5">{m.runId && m.status !== 'running' ? <Downloads runId={m.runId} module={m.name} /> : <span className="text-ink-3">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="mt-5 text-[13.5px] text-ink">Associated defects</h3>
      {e.defects.length ? (
        <ul className="mt-2 grid grid-cols-1 gap-x-6 xl:grid-cols-2">
          {e.defects.map((d) => (
            <li key={d.id} className="border-b border-line">
              <button onClick={() => goReport('defects')} className="flex w-full items-center gap-3 py-2 text-left text-[12.5px] hover:bg-white/[0.03]">
                <span className="shrink-0 tabular-nums text-ink-2">{d.id}</span>
                <span className="min-w-0 flex-1 truncate text-ink" title={d.title}>{d.title}</span>
                <span className="shrink-0 text-[11.5px] text-ink-3">{d.status ?? 'Status not set'}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[12.5px] text-ink-3">{e.totals.failed ? 'No defect is linked to the failures of this execution.' : 'No defect is associated with this execution.'}</p>
      )}
    </Card>
  );
}

export function HistoryPage({ id, onMenu }: { id: string | null; onMenu: () => void }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api.history().then((list) => {
      setEntries(list);
      setError('');
    }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  // a regression starting, moving to its next module or ending
  useEffect(() => subscribeRuns(() => {}, load), [load]);

  const selected = entries?.find((e) => e.id === id) ?? (id ? null : entries?.[0] ?? null);

  return (
    <div className="flex flex-col gap-5">
      <motion.header initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT }} className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <button onClick={onMenu} aria-label="Open navigation" className="grid size-9 place-items-center rounded-full border border-line text-ink-2 lg:hidden"><Menu size={16} /></button>
          <button onClick={goDashboard} className="flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink"><ArrowLeft size={14} /> Dashboard</button>
          <div className="ml-auto"><ThemeToggle /></div>
        </div>
        <div>
          <h1 className="text-[30px] font-light leading-tight tracking-[-0.01em] text-ink sm:text-[36px]">Execution History<ProjectName /></h1>
          <p className="mt-1 text-[12.5px] text-ink-2">Every regression run of this project, newest first. Single module runs are on each module's page.</p>
        </div>
      </motion.header>

      {error && <p role="alert" className="rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-[12.5px] text-ink">{error}</p>}
      {!entries ? (
        !error && <p className="py-20 text-center text-[13px] text-ink-3">Loading history…</p>
      ) : !entries.length ? (
        <Card className="p-10 text-center" label="No regression yet">
          <p className="text-[14px] text-ink">No regression has been run yet.</p>
          <p className="mt-1 text-[12.5px] text-ink-2">Each regression you run appears here when it starts, and stays after later runs.</p>
        </Card>
      ) : (
        <>
          <List entries={entries} selected={selected?.id ?? ''} />
          {selected ? <Details key={selected.id} e={selected} /> : (
            <Card className="p-8 text-center" label="Execution unavailable">
              <p className="text-[13px] text-ink">This project has no regression "{id}".</p>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
