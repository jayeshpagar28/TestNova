/**
 * The Default plan's dashboard data (GET /api/module-reports): each module with the test cases of
 * its manual testing, its defects and their screenshots, from the same model as the QA report.
 */
import { useEffect, useState } from 'react';
import { onServerEvent } from './events';
import { forThisProject, withProject } from './projects';
import { evidenceSrc, type Tone } from './report';

export type CaseStatus = 'Passed' | 'Failed' | 'Blocked' | 'Not Executed';

export interface ModuleCase {
  id: string;
  title: string;
  priority: string | null;
  status: CaseStatus;
  steps: string;
  expected: string;
  actual: string | null;
  defectIds: string[];
  screenshots: string[];
}

export interface ModuleDefect {
  id: string;
  title: string;
  description: string;
  severity: string;
  priority: string;
  status: string;
  open: boolean;
  testCases: string[];
  screenshots: string[];
}

export interface ModuleReport {
  id: string;
  name: string;
  status: { label: string; tone: Tone };
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  notExecuted: number;
  testCases: ModuleCase[];
  defects: ModuleDefect[];
}

/** One module's defect report (the Defect Sheet export, limited to that module). */
export const moduleDefectReportUrl = (moduleId: string) => withProject(`/api/reports/defects?module=${encodeURIComponent(moduleId)}`);

/** A workspace-relative screenshot path as a URL: manual and run evidence, or any other stage output. */
export const screenshotUrl = (path: string) => evidenceSrc(path) ?? withProject(`/api/pipeline/file?path=${encodeURIComponent(path)}`);

/**
 * The modules, re-read when the pipeline moves and every 15 s (a defect's status can be changed on
 * the report page). `modules` is null until the first answer.
 */
export function useModuleReports() {
  const [modules, setModules] = useState<ModuleReport[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    let seen = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      fetch(withProject('/api/module-reports'))
        .then(async (res) => {
          const body = (await res.json().catch(() => ({}))) as { modules?: ModuleReport[]; error?: string };
          if (!res.ok || !body.modules) throw new Error(body.error ?? `HTTP ${res.status}`);
          if (!alive) return;
          setError('');
          // an unchanged answer keeps the same objects, so nothing re-renders
          const text = JSON.stringify(body.modules);
          if (text !== seen) {
            seen = text;
            setModules(body.modules);
          }
        })
        .catch((e: Error) => alive && setError(e.message));
    load();
    const poll = setInterval(load, 15_000);
    const stop = onServerEvent((raw) => {
      const event = raw as unknown as { type: string; projectId?: string; pipeline?: { projectId: string } };
      const mine = event.type === 'resync' || ((event.type === 'pipeline' || event.type === 'catalogue') && forThisProject(event.pipeline?.projectId ?? event.projectId));
      if (!mine) return;
      clearTimeout(timer);
      timer = setTimeout(load, 800);
    });
    return () => {
      alive = false;
      clearInterval(poll);
      clearTimeout(timer);
      stop();
    };
  }, []);

  return { modules, error };
}
