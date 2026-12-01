/**
 * A module of a Default plan project: its manual test cases, its defects with their screenshots, and
 * a defect report of this module alone. (Pro projects use the automation module page.)
 */
import { Fragment, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Camera, ChevronDown, FileSpreadsheet, FileText, Menu } from 'lucide-react';
import { Card, CardTitle, Chips } from '../Card';
import { ProjectName } from '../ProjectName';
import { ThemeToggle } from '../ThemeToggle';
import { TEST_STATUS } from '../module/StatusBadge';
import { EASE_OUT } from '../../theme';
import { goDashboard } from '../../lib/router';
import { useModuleReports, type CaseStatus, type ModuleCase, type ModuleDefect, type ModuleReport } from '../../data/module-reports';
import { moduleReportUrl } from '../../data/api';
import { DownloadMenu } from '../DownloadMenu';
import type { Tone } from '../../data/report';
import { ScreenshotViewer, Thumbnails, type Shots } from './ScreenshotViewer';

const TONE: Record<Tone, string> = {
  green: 'border-good/40 bg-good/10 text-good',
  red: 'border-bad/40 bg-bad/10 text-bad',
  orange: 'border-warn/40 bg-warn/10 text-warn',
  grey: 'border-line text-ink-3',
  blue: 'border-electric/40 bg-electric/10 text-electric',
};

const CASE: Record<CaseStatus, keyof typeof TEST_STATUS> = { Passed: 'passed', Failed: 'failed', Blocked: 'blocked', 'Not Executed': 'notrun' };

/** Status carries an icon and a word, so it never rests on colour alone. */
function CaseBadge({ status }: { status: CaseStatus }) {
  const { icon: Icon, color } = TEST_STATUS[CASE[status]];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-ink">
      <Icon size={13} strokeWidth={2} style={{ color }} aria-hidden /> {status}
    </span>
  );
}

function Figure({ label, value, tone = '' }: { label: string; value: number; tone?: string }) {
  return (
    <div className="flex flex-col">
      <span className={`text-[26px] font-light leading-tight tabular-nums ${tone || 'text-ink'}`}>{value}</span>
      <span className="text-[11px] text-ink-3">{label}</span>
    </div>
  );
}

function Cases({ module, onOpen }: { module: ModuleReport; onOpen: (s: Shots) => void }) {
  const [filter, setFilter] = useState<'all' | CaseStatus>('all');
  const [open, setOpen] = useState<string | null>(null);
  const rows = module.testCases.filter((t) => filter === 'all' || t.status === filter);

  const detail = (t: ModuleCase) => (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-[12px] md:grid-cols-3">
      {([['Steps', t.steps], ['Expected result', t.expected], ['Actual result', t.actual ?? 'Not recorded']] as const).map(([k, v]) => (
        <div key={k}>
          <dt className="text-ink-3">{k}</dt>
          <dd className="mt-0.5 whitespace-pre-line text-ink-2">{v}</dd>
        </div>
      ))}
      {t.screenshots.length > 0 && (
        <div className="md:col-span-3">
          <dt className="mb-1 text-ink-3">Screenshots</dt>
          <dd><Thumbnails title={`${t.id} ${t.title}`} paths={t.screenshots} onOpen={onOpen} /></dd>
        </div>
      )}
    </dl>
  );

  return (
    <Card delay={0.2} className="p-5" label="Test cases">
      <CardTitle
        right={module.testCases.length > 0 && (
          <Chips
            label={`Filter test cases of ${module.name}`}
            value={filter}
            onChange={setFilter}
            options={[{ value: 'all', label: `All ${module.total}` }, { value: 'Failed', label: `Failed ${module.failed}` }, { value: 'Passed', label: `Passed ${module.passed}` }, { value: 'Blocked', label: `Blocked ${module.blocked}` }]}
          />
        )}
      >
        Test cases
      </CardTitle>
      {!module.testCases.length ? (
        <p className="mt-3 text-[12.5px] text-ink-3">No test case is planned or recorded for this module yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-[12.5px]">
            <caption className="sr-only">Test cases of {module.name}</caption>
            <thead>
              <tr className="border-b border-line text-left text-[11.5px] text-ink-3">
                {['Test case', 'Title', 'Priority', 'Status', 'Defects'].map((h) => <th key={h} scope="col" className="py-2 pr-3 font-normal">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <Fragment key={t.id}>
                  <tr className="border-b border-line align-top">
                    <th scope="row" className="py-2 pr-3 text-left font-normal">
                      <button onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id} className="flex items-center gap-1 whitespace-nowrap text-ink hover:text-lilac">
                        <ChevronDown size={12} className={`shrink-0 transition ${open === t.id ? '' : '-rotate-90'}`} aria-hidden /> {t.id}
                      </button>
                    </th>
                    <td className="py-2 pr-3 text-ink-2">
                      {t.title}
                      {t.screenshots.length > 0 && (
                        <button onClick={() => onOpen({ title: `${t.id} ${t.title}`, paths: t.screenshots, index: 0 })} className="ml-2 inline-flex items-center gap-1 text-[11px] text-electric hover:underline">
                          <Camera size={11} aria-hidden /> {t.screenshots.length}<span className="sr-only"> screenshots, view</span>
                        </button>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-ink-3">{t.priority ?? '—'}</td>
                    <td className="py-2 pr-3"><CaseBadge status={t.status} /></td>
                    <td className="py-2 pr-3 text-ink-2">{t.defectIds.join(', ') || '—'}</td>
                  </tr>
                  {open === t.id && (
                    <tr className="border-b border-line bg-white/[0.02]">
                      <td colSpan={5} className="px-3 py-3">{detail(t)}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="py-4 text-center text-[12px] text-ink-3">No {filter.toLowerCase()} test case in this module.</p>}
        </div>
      )}
    </Card>
  );
}

function DefectCard({ d, onOpen }: { d: ModuleDefect; onOpen: (s: Shots) => void }) {
  return (
    <li className="flex flex-col gap-2 rounded-2xl border border-line bg-white/[0.02] p-3">
      <div className="flex flex-wrap items-start gap-2">
        <span className="text-[12px] text-ink-3">{d.id}</span>
        <p className="min-w-0 flex-1 text-[13px] text-ink">{d.title}</p>
        <span className={`rounded-full border px-2 py-0.5 text-[10.5px] ${d.open ? TONE.red : TONE.green}`}>{d.status}</span>
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px]">
        <div className="flex gap-1"><dt className="text-ink-3">Severity</dt><dd className="text-ink">{d.severity}</dd></div>
        <div className="flex gap-1"><dt className="text-ink-3">Priority</dt><dd className="text-ink">{d.priority}</dd></div>
        <div className="flex gap-1"><dt className="text-ink-3">Test case</dt><dd className="text-ink">{d.testCases.join(', ') || 'None linked'}</dd></div>
      </dl>
      <p className="whitespace-pre-line text-[12px] text-ink-2">{d.description}</p>
      <Thumbnails title={`${d.id} ${d.title}`} paths={d.screenshots} onOpen={onOpen} />
    </li>
  );
}

export function DefaultModulePage({ id, onMenu }: { id: string; onMenu: () => void }) {
  const { modules, error } = useModuleReports();
  const [shots, setShots] = useState<Shots | null>(null);
  const module = modules?.find((m) => m.id === id) ?? null;

  return (
    <div className="flex flex-col gap-5">
      <motion.header initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT }} className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <button onClick={onMenu} aria-label="Open navigation" className="grid size-9 place-items-center rounded-full border border-line text-ink-2 lg:hidden"><Menu size={16} /></button>
          <button onClick={goDashboard} className="flex items-center gap-1.5 text-[13px] text-ink-2 hover:text-ink"><ArrowLeft size={14} /> Dashboard</button>
          <div className="ml-auto"><ThemeToggle /></div>
        </div>
        {module && (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-[30px] font-light leading-tight tracking-[-0.01em] text-ink sm:text-[36px]">{module.name}<ProjectName /></h1>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
                <span className={`rounded-full border px-2 py-0.5 text-[10.5px] ${TONE[module.status.tone]}`}>{module.status.label}</span>
                Results of the human-like testing, with the defects recorded for this module
              </p>
            </div>
            <DownloadMenu
              sections={[
                {
                  heading: 'Human-like testing results',
                  empty: 'No test case of this module has a result yet.',
                  items: module.passed + module.failed + module.blocked ? [
                    { href: moduleReportUrl(module.id, 'module', 'pdf'), label: 'Download Test Report (PDF)', icon: FileText },
                    { href: moduleReportUrl(module.id, 'module', 'xlsx'), label: 'Download Test Report (Excel)', icon: FileSpreadsheet },
                  ] : [],
                },
                {
                  heading: 'All defects of this module',
                  empty: 'No defect is recorded for this module.',
                  items: module.defects.length ? [
                    { href: moduleReportUrl(module.id, 'defects', 'pdf'), label: 'Download Defect Report (PDF)', icon: FileText },
                    { href: moduleReportUrl(module.id, 'defects', 'xlsx'), label: 'Download Defect Report (Excel)', icon: FileSpreadsheet },
                  ] : [],
                },
              ]}
            />
          </div>
        )}
      </motion.header>

      {error && <p role="alert" className="rounded-xl border border-bad/40 bg-bad/10 px-3 py-2 text-[12.5px] text-ink">The module results could not be loaded: {error}</p>}
      {!modules ? (
        !error && <p className="py-20 text-center text-[13px] text-ink-3">Loading results…</p>
      ) : !module ? (
        <Card className="p-8 text-center" label="Module unavailable">
          <p className="text-[14px] text-ink">This project has no module "{id}".</p>
        </Card>
      ) : (
        <>
          <Card delay={0.1} className="p-5" label="Module totals">
            <div className="flex flex-wrap gap-x-10 gap-y-4">
              <Figure label="Test cases" value={module.total} />
              <Figure label="Passed" value={module.passed} tone={module.passed ? 'text-good' : ''} />
              <Figure label="Failed" value={module.failed} tone={module.failed ? 'text-bad' : ''} />
              <Figure label="Blocked" value={module.blocked} tone={module.blocked ? 'text-warn' : ''} />
              <Figure label="Not executed" value={module.notExecuted} />
              <Figure label="Defects" value={module.defects.length} tone={module.defects.length ? 'text-bad' : ''} />
            </div>
          </Card>
          <Cases module={module} onOpen={setShots} />
          <Card delay={0.3} className="p-5" label="Defects">
            <CardTitle>Defects</CardTitle>
            {module.defects.length ? (
              <ul className="mt-3 grid grid-cols-1 gap-2 xl:grid-cols-2">
                {module.defects.map((d) => <DefectCard key={d.id} d={d} onOpen={setShots} />)}
              </ul>
            ) : (
              <p className="mt-2 text-[12.5px] text-ink-3">
                {module.failed ? `No defect is recorded for the ${module.failed} failed test case${module.failed === 1 ? '' : 's'} yet. Defects appear after Defect Analysis runs.` : 'No defect is recorded for this module.'}
              </p>
            )}
          </Card>
        </>
      )}
      {shots && <ScreenshotViewer shots={shots} onClose={() => setShots(null)} />}
    </div>
  );
}
