import { AlertTriangle, FileSpreadsheet, FileText, ScrollText } from 'lucide-react';
import type { Run, RunSummary, RunTest } from '../../data/api';
import { moduleReportUrl, reportUrl } from '../../data/api';
import { DownloadMenu } from '../DownloadMenu';
import { clock, dateTimeMs } from '../../lib/format';
import { Card, CardTitle } from '../Card';
import { RunBadge, StatusBadge } from './StatusBadge';

const METRICS: { key: keyof RunSummary['counts'] | 'defects' | 'duration'; label: string }[] = [
  { key: 'total', label: 'Total test cases' },
  { key: 'passed', label: 'Passed' },
  { key: 'failed', label: 'Failed' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'notrun', label: 'Not Run' },
  { key: 'defects', label: 'Defects' },
  { key: 'duration', label: 'Execution duration' },
];

/** A Pro module's reports: those of the chosen execution, then the module's defects. */
export function ReportMenu({ run, moduleId, hasDefects }: { run: RunSummary | null; moduleId: string; hasDefects: boolean }) {
  const done = run && run.status !== 'running' ? run : null;
  return (
    <DownloadMenu
      sections={[
        {
          heading: done ? `Execution ${done.id}` : 'Test report',
          empty: 'Test reports come from finished executions.',
          items: done ? [
            { href: reportUrl(done.id, 'pdf'), label: 'Download Test Report (PDF)', icon: FileText },
            { href: reportUrl(done.id, 'xlsx'), label: 'Download Test Report (Excel)', icon: FileSpreadsheet },
            { href: reportUrl(done.id, 'detailed'), label: 'Download Detailed Execution Report', icon: ScrollText },
          ] : [],
        },
        {
          heading: 'All defects of this module',
          empty: 'No defect is recorded for this module.',
          items: hasDefects ? [
            { href: moduleReportUrl(moduleId, 'defects', 'pdf'), label: 'Download Defect Report (PDF)', icon: FileText },
            { href: moduleReportUrl(moduleId, 'defects', 'xlsx'), label: 'Download Defect Report (Excel)', icon: FileSpreadsheet },
          ] : [],
        },
      ]}
    />
  );
}

/** One execution of this module: the latest, or whichever was picked from the history. */
export function ExecutionSummary({
  summary, run, isLatest, onLatest, onOpenTest,
}: {
  summary: RunSummary | null;
  run: Run | null;
  isLatest: boolean;
  onLatest: () => void;
  onOpenTest: (t: RunTest) => void;
}) {
  if (!summary) {
    return (
      <Card className="p-5" delay={0.3} label="Execution summary">
        <CardTitle>Execution summary</CardTitle>
        <p className="mt-4 text-[13px] leading-relaxed text-ink-2">This module has not been executed yet, so every test case is Not Run. The summary appears after the first execution.</p>
      </Card>
    );
  }
  const c = summary.counts;
  const value = (key: (typeof METRICS)[number]['key']) => {
    if (key === 'defects') return summary.defects.length;
    if (key === 'duration') return summary.durationMs == null ? '—' : clock(summary.durationMs);
    if (key === 'skipped') return c.skipped + c.blocked;
    return c[key];
  };
  const failed = run?.tests.filter((t) => t.status === 'failed') ?? [];

  return (
    <Card className="p-5" delay={0.3} label="Execution summary">
      <CardTitle right={<RunBadge status={summary.status} />}>Execution summary</CardTitle>
      <p className="mt-1 text-[12px] text-ink-2">
        {summary.id} · {dateTimeMs(summary.startedAt)}
        {summary.scope === 'test' && ` · ${summary.target?.id} only`}
        {!isLatest && (
          <button onClick={onLatest} className="ml-2 text-lilac hover:underline">Back to latest</button>
        )}
      </p>

      {summary.lanes && summary.lanes.length > 0 && (
        <div className="mt-3" aria-label="Browsers, run in parallel">
          <p className="text-[11px] uppercase tracking-wide text-ink-3">Browsers · run in parallel</p>
          <ul className="mt-1.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(summary.lanes.length, 3)}, minmax(0, 1fr))` }}>
            {summary.lanes.map((l) => {
              const tone = l.status === 'passed' ? 'text-good' : l.status === 'failed' || l.status === 'error' ? 'text-bad' : l.status === 'unavailable' ? 'text-warn' : 'text-ink-2';
              return (
                <li key={l.browser} title={l.reason ?? undefined} className="rounded-xl border border-line-2 px-2.5 py-2">
                  <p className="text-[12.5px] capitalize text-ink">{l.browser === 'default' ? 'All browsers' : l.browser}</p>
                  <p className={`text-[11.5px] ${tone}`}>
                    {l.status === 'unavailable' ? 'Unavailable' : l.status === 'running' ? 'Running…' : l.status === 'pending' ? 'Starting…' : l.status}
                    {l.passed + l.failed > 0 && <span className="tabular-nums text-ink-2"> · {l.passed}✓ {l.failed}✗</span>}
                  </p>
                  {l.reason && <p className="mt-1 text-[11px] leading-snug text-ink-3">{l.reason}</p>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {summary.status === 'skipped' && <p className="mt-3 text-[12.5px] text-warn">No test passed or failed: every test in this execution skipped itself.</p>}
      {summary.errors.length > 0 && (
        <div className="mt-3 rounded-2xl border border-bad/40 bg-bad/10 p-3">
          <p className="flex items-center gap-2 text-[12.5px] text-ink"><AlertTriangle size={14} className="text-bad" aria-hidden /> The execution reported an error</p>
          <pre className="mt-2 max-h-[180px] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-ink-2">{summary.errors.join('\n')}</pre>
        </div>
      )}

      <dl className="mt-3 divide-y divide-line">
        {METRICS.map((m) => (
          <div key={m.key} className="flex items-center justify-between py-2 text-[13px]">
            <dt className="text-ink-2">{m.label}</dt>
            <dd className="tabular-nums text-ink">{value(m.key)}</dd>
          </div>
        ))}
      </dl>

      {failed.length > 0 && (
        <div className="mt-3">
          <h3 className="text-[12px] text-ink-2">Failures in this execution</h3>
          <ul className="mt-1.5 max-h-[220px] space-y-1 overflow-auto">
            {failed.map((t) => (
              <li key={t.key}>
                <button onClick={() => onOpenTest(t)} className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12px] hover:bg-white/[0.04]">
                  <StatusBadge status="failed" />
                  <span className="truncate text-ink-2">{t.id} {t.scenario}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
