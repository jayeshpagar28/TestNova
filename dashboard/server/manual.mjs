/**
 * The Default plan's record of testing: what stage 4 wrote by hand. Default has no automated specs
 * or executions, so the report engine (qa-report.mjs) reads this instead, in the same shapes:
 *
 *   modules  the knowledge base, with every test case of the module's plan and results tables
 *   runs     one per module that has a results file: each row's Pass / Fail / Blocked
 *   evidence screenshots the row names, and files named after the case (<TC id>_<short>.png)
 *
 * Files: qa/04-exploratory/<module-id>-results.md, or qa/04-exploratory/<type>/... for a combined
 * run. Nothing is inferred: a plan case with no result row was not executed, and a Status that is not
 * Pass, Fail or Blocked is reported as such a problem, never guessed.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { workspaceDir } from './workspace.mjs';
import { TESTING_TYPES } from './testing-types.mjs';

export const MANUAL_SOURCE = 'Manual testing';
const IMAGE = /\.(png|jpe?g|webp)$/i;
const IMAGE_PATH = /[^\s,;()<>[\]|`'"]+\.(?:png|jpe?g|webp)/gi;
const STATUS = [[/^pass/i, 'passed'], [/^fail/i, 'failed'], [/^blocked/i, 'blocked']];
const EMPTY_CELL = /^(—|–|-|n\/?a|)$/i;

const titleCase = (slug) => slug.replace(/(^|-)(\w)/g, (_, s, c) => (s ? ' ' : '') + c.toUpperCase());
const cell = (v) => {
  const s = String(v ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/\\\|/g, '|').trim();
  return EMPTY_CELL.test(s) ? null : s;
};

/** The folders a stage writes into: its own, and one per testing type of a combined run. */
const foldersOf = (root) => [root, ...Object.keys(TESTING_TYPES).map((k) => join(root, k))].filter((d) => existsSync(d));

/** `<module-id><suffix>` files of a stage folder. */
function moduleFiles(root, suffix) {
  return foldersOf(root).flatMap((dir) => readdirSync(dir)
    .filter((f) => f.endsWith(suffix) && statSync(join(dir, f)).isFile())
    .map((f) => ({ moduleId: f.slice(0, -suffix.length), dir, file: join(dir, f) })));
}

/** Every test case row of a file's tables, as { header name: cell }, found by the ID column. */
export function tableRows(text) {
  const rows = [];
  let header = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('|')) {
      header = null;
      continue;
    }
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    if (/^(id|test case id)$/i.test(cells[0] ?? '')) header = cells;
    else if (header && /^TC-/.test(cells[0] ?? '')) {
      const at = (re) => cell(cells[header.findIndex((h) => re.test(h))]);
      rows.push({
        id: cells[0].split(/\s/)[0],
        title: at(/^(test )?title$/i),
        description: at(/^description$/i),
        steps: at(/^(test )?steps/i),
        testData: at(/^test data/i),
        expected: at(/^expected/i),
        actual: at(/^actual/i),
        status: at(/^status$/i),
        priority: at(/^(priority|pri)$/i),
        created: at(/created/i),
        deviation: at(/^deviation/i),
        screenshot: at(/^screenshot/i),
      });
    }
  }
  return rows;
}

function knowledgeModules(ws) {
  try {
    const kb = JSON.parse(readFileSync(join(ws, 'qa', '00-knowledge-base', 'knowledge-base.json'), 'utf8'));
    return (kb.modules ?? []).filter((m) => !m.skip).map((m) => ({ id: m.id, name: m.name, order: Number(m.order) || 999, icon: m.icon || 'Box', description: m.description ?? '' }));
  } catch {
    return [];
  }
}

/** A path an agent wrote, as an existing file inside the workspace, or null. */
export function evidencePath(ws, raw, bases = []) {
  const p = String(raw).replace(/^\.\//, '');
  for (const base of [ws, ...bases, join(ws, 'qa', '04-exploratory')]) {
    const abs = resolve(base, p);
    if (abs.startsWith(resolve(ws) + sep) && existsSync(abs) && statSync(abs).isFile()) return abs;
  }
  return null;
}

const relTo = (ws, abs) => relative(ws, abs).split(sep).join('/');

/** The browser, viewport and date a results file's header states. */
function headerOf(text) {
  const head = text.split('\n').filter((l) => !l.startsWith('|')).slice(0, 12).join(' ');
  const field = (name) => head.match(new RegExp(`\\*\\*${name}:?\\*\\*:?\\s*([^*]+?)(?=\\s+-\\s+\\*\\*|\\s*\\*\\*|$)`, 'i'))?.[1]?.trim() ?? null;
  return {
    browser: field('Browser')?.match(/chromium|firefox|webkit/i)?.[0]?.toLowerCase() ?? null,
    viewport: field('Viewport')?.match(/\d{3,4}\s*[x×]\s*\d{3,4}/i)?.[0] ?? null,
    date: field('Date')?.match(/\d{1,2}[- ][A-Za-z]{3}[- ]\d{4}|\d{4}-\d{2}-\d{2}/)?.[0] ?? null,
  };
}

/** Ids of the failed cases in a stage folder's results files that have no screenshot on disk. */
export function failedWithoutScreenshot(ws, folder) {
  const dir = join(ws, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('-results.md')).flatMap((f) => {
    const shotDir = join(dir, 'evidence', f.slice(0, -'-results.md'.length));
    const named = existsSync(shotDir) ? readdirSync(shotDir).filter((x) => IMAGE.test(x)) : [];
    return tableRows(readFileSync(join(dir, f), 'utf8'))
      .filter((row) => /^fail/i.test(row.status ?? ''))
      .filter((row) => !named.some((x) => x.startsWith(`${row.id}_`) || x.startsWith(`${row.id}.`))
        && !(String(row.screenshot ?? '').match(IMAGE_PATH) ?? []).some((raw) => evidencePath(ws, raw, [dir, shotDir])))
      .map((row) => row.id);
  });
}

/**
 * Ids of the provisional bugs in a stage folder's summary.md that have no screenshot on disk. A bug
 * can come from a case that passed, so the failed cases alone do not cover them. Only tables with a
 * Screenshot column are bug lists.
 */
export function bugsWithoutScreenshot(ws, folder) {
  const dir = join(ws, folder);
  const file = join(dir, 'summary.md');
  if (!existsSync(file)) return [];
  const missing = [];
  let column = -1;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('|')) {
      column = -1;
      continue;
    }
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    if (column < 0) {
      column = cells.findIndex((c) => /^screenshot/i.test(c));
      continue;
    }
    if (!/^BUG-\d+/.test(cells[0] ?? '')) continue;
    const named = String(cells[column] ?? '').match(IMAGE_PATH) ?? [];
    if (!named.some((raw) => evidencePath(ws, raw, [dir]))) missing.push(cells[0].split(/\s/)[0]);
  }
  return missing;
}

const resultFiles = (ws) => moduleFiles(join(ws, 'qa', '04-exploratory'), '-results.md');

export const hasManualResults = (pid) => resultFiles(workspaceDir(pid)).length > 0;

/** The project's manual testing as modules and runs, with the problems found while reading it. */
export function readManualResults(pid) {
  const ws = workspaceDir(pid);
  const problems = [];
  const files = resultFiles(ws);
  const modules = new Map(knowledgeModules(ws).map((m) => [m.id, { ...m, entries: new Map(), results: new Map(), files: 0, writtenAt: 0 }]));
  const moduleOf = (id, source) => {
    if (!modules.has(id)) {
      problems.push({ check: 'Coverage', message: `${source} is for "${id}", which is not a module of the knowledge base.`, source });
      modules.set(id, { id, name: titleCase(id), order: 999, icon: 'Box', description: '', entries: new Map(), results: new Map(), files: 0, writtenAt: 0 });
    }
    return modules.get(id);
  };
  const entryOf = (m, row) => {
    const old = m.entries.get(row.id) ?? {};
    const pick = (k) => row[k] ?? old[k] ?? null;
    m.entries.set(row.id, { id: row.id, title: pick('title'), description: pick('description'), steps: pick('steps'), testData: pick('testData'), expected: pick('expected'), priority: pick('priority'), created: pick('created') });
  };

  for (const { moduleId, file } of moduleFiles(join(ws, 'qa', '03-test-plan'), '-test-plan.md')) {
    // a plan of a module the knowledge base does not have (or has marked skip) is not counted
    const m = modules.get(moduleId);
    if (m) for (const row of tableRows(readFileSync(file, 'utf8'))) entryOf(m, row);
  }

  const header = { browsers: new Set(), viewports: new Set(), dates: new Set() };
  for (const { moduleId, dir, file } of files) {
    const source = relTo(ws, file);
    const text = readFileSync(file, 'utf8');
    const m = moduleOf(moduleId, source);
    m.files += 1;
    m.writtenAt = Math.max(m.writtenAt, statSync(file).mtimeMs);
    const head = headerOf(text);
    if (head.browser) header.browsers.add(head.browser);
    if (head.viewport) header.viewports.add(head.viewport);
    if (head.date) header.dates.add(head.date);

    const shotDirs = [join(dir, 'evidence', moduleId)];
    const named = existsSync(shotDirs[0]) ? readdirSync(shotDirs[0]).filter((f) => IMAGE.test(f)) : [];
    const rows = tableRows(text);
    if (!rows.length) problems.push({ check: 'Manual results', message: `${source} has no test case table.`, source });
    for (const row of rows) {
      // the plan's wording of the case wins; the results fill what the plan does not say
      const planned = m.entries.get(row.id);
      entryOf(m, planned ? { ...row, ...Object.fromEntries(Object.entries(planned).filter(([, v]) => v != null)) } : row);
      const status = STATUS.find(([re]) => re.test(row.status ?? ''))?.[1] ?? null;
      if (!status) problems.push({ check: 'Manual results', message: `${row.id} has the status "${row.status ?? ''}", not Pass, Fail or Blocked; it is reported as Not Executed.`, source });
      if (m.results.has(row.id)) problems.push({ check: 'Manual results', message: `${row.id} has more than one result row; the last one is used.`, source });

      const shots = new Map();
      for (const raw of String(row.screenshot ?? '').match(IMAGE_PATH) ?? []) {
        const abs = evidencePath(ws, raw, [dir, shotDirs[0]]);
        if (abs) shots.set(abs.toLowerCase(), abs);
        else problems.push({ check: 'Evidence', message: `${row.id} names the screenshot "${raw}", but the file does not exist.`, source });
      }
      // stage 4 names each failure screenshot after its case
      for (const f of named.filter((x) => x.startsWith(`${row.id}_`) || x.startsWith(`${row.id}.`))) {
        const abs = resolve(shotDirs[0], f);
        shots.set(abs.toLowerCase(), abs);
      }
      m.results.set(row.id, {
        status: status ?? 'notrun',
        actual: row.actual,
        deviation: row.deviation,
        evidence: [...shots.values()].map((abs) => ({ name: 'screenshot', contentType: /\.png$/i.test(abs) ? 'image/png' : /\.webp$/i.test(abs) ? 'image/webp' : 'image/jpeg', file: basename(abs), path: abs, rel: relTo(ws, abs) })),
      });
    }
  }

  const out = [];
  const runs = new Map();
  const browser = header.browsers.size === 1 ? [...header.browsers][0] : null;
  for (const m of [...modules.values()].sort((a, b) => a.order - b.order)) {
    const tests = [...m.entries.values()].map((e) => ({
      key: `${m.id}#${e.id}`, id: e.id, title: e.title ?? e.id, scenario: e.title ?? e.id, planDescription: e.description, description: '',
      priority: e.priority, steps: e.steps, testData: e.testData, expected: e.expected, created: e.created, knownDefect: null,
    }));
    out.push({ id: m.id, name: m.name, order: m.order, icon: m.icon, description: m.description, tests });
    if (!m.files) continue;
    const results = tests.filter((t) => m.results.has(t.id)).map((t) => {
      const r = m.results.get(t.id);
      return {
        key: t.key, id: t.id, title: t.title, scenario: t.title, status: r.status, durationMs: null, expectedResult: t.expected,
        actual: r.actual, deviation: r.deviation, skipReason: r.status === 'blocked' ? r.actual ?? 'no reason recorded' : null, evidence: r.evidence,
      };
    });
    const n = (s) => results.filter((t) => t.status === s).length;
    runs.set(m.id, {
      id: MANUAL_SOURCE, manual: true, writtenAt: m.writtenAt, moduleId: m.id, moduleName: m.name, scope: 'module', status: n('failed') ? 'failed' : 'passed',
      startedAt: null, endedAt: null, durationMs: null, tests: results, errors: [], log: [],
      lanes: browser ? [{ browser, passed: n('passed'), failed: n('failed') }] : [],
    });
  }
  return { modules: out, runs, problems, dates: [...header.dates], viewport: header.viewports.size === 1 ? [...header.viewports][0] : null };
}
