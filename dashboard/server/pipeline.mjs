/**
 * The AI Pipeline: 8 stages, each a Claude agent from .claude/agents, run one at a time through the
 * Claude Agent SDK (fallback: the `claude` CLI with stream-json). State lives in
 * projects/<id>/pipeline.json so a refresh or a server restart shows the truth; a stage the server
 * was running when it stopped is marked failed, never passed.
 *
 * Every project has its own pipeline, run in its own workspace (projects/<id>/, see workspace.mjs):
 * the agents' working directory is that folder, so their qa/, tests/ and src/ outputs belong to that
 * project alone. Projects' pipelines are independent; each runs one stage at a time.
 *
 * A stage passes only when its expected output files exist and validate. The agent saying it is
 * done is not enough.
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { ROOT, buildCatalogue } from './catalogue.mjs';
import { projectView, secretValues } from './knowledge.mjs';
import { storeFor } from './store.mjs';
import { writeDefectSheet } from './reports.mjs';
import { writeQaReport } from './qa-render.mjs';
import { androidOnly, ensureWorkspace, isProjectId, projectIds, workspaceDir } from './workspace.mjs';
import { prepareDevice } from './android.mjs';
import { androidSession } from './android-tools.mjs';
import { listApks } from './enterprise.mjs';
import { guardHook } from './guard.mjs';
import { liveBegin, liveEnd } from './live.mjs';
import { CHECKPOINT_RULES, assessCheckpoint, clearCheckpoint, lastStepsFrom, readCheckpoint, resumeBrief } from './checkpoint.mjs';
import { TESTING_TYPES, guardOf, isCombined, labelOf, needsAuthorization, planDir, resolveStage, resultsDir, sameTypes, stageParts, typeKeys, typeOf, typePrompt, unavailable } from './testing-types.mjs';
import { inPlan, planName, planOf, planPrompt, planStages, sameStages } from './plan.mjs';
import { bugsWithoutScreenshot, failedWithoutScreenshot } from './manual.mjs';
import { agentEnv, aiLabel, createExecution, currentChoice, listExecutions, recordStage, sameChoice, withAi } from './ai-config.mjs';

const LOG_KEEP = 500;
/** Wall-clock limit per stage attempt; a stage that hits it is resumable, like an interrupted one. */
const STAGE_TIMEOUT_MS = Number(process.env.TESTNOVA_STAGE_TIMEOUT_MIN ?? 90) * 60_000;
/** Tools that would let an agent idle or wake itself later: an unattended stage must run straight through. */
const DISALLOWED_TOOLS = ['ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'Monitor', 'RemoteTrigger', 'PushNotification', 'EnterWorktree', 'ExitWorktree', 'TaskStop'];
/** PIDs no agent command may kill: this server and the process that launched it. */
const PROTECTED_PIDS = () => [String(process.pid), String(process.ppid)];

/**
 * Modules whose newest executed run is older than the code it ran: the module's spec
 * (tests/e2e/NN-<id>.spec.ts), the shared page objects, components, fixtures and data (src/),
 * or playwright.config.ts. `runs` is newest first. Returns "module (spec changed 10:42, last
 * run 10:31)" lines.
 */
function staleModules({ runs, kbModules, listFiles, mtime }) {
  const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);
  const shared = Math.max(mtime('src'), mtime('playwright.config.ts'), mtime('android.config.ts'));
  const specs = listFiles('tests/e2e', (f) => /^\d+-.+\.spec\.ts$/.test(f));
  const out = [];
  for (const m of kbModules()) {
    const last = runs.find((r) => r.moduleId === m.id);
    if (!last) continue;
    const spec = specs.find((f) => f.replace(/^tests\/e2e\/\d+-/, '').replace(/\.spec\.ts$/, '') === m.id);
    const specAt = spec ? mtime(spec) : 0;
    const changed = Math.max(specAt, shared);
    // 2 s of grace: a run started right after a save reads the saved file
    if (changed > last.startedAt + 2000) out.push(`${m.id} (${specAt >= shared ? 'its spec' : 'shared page objects/fixtures'} changed ${clock(changed)}, last run ${last.id} started ${clock(last.startedAt)})`);
  }
  return out;
}

// ── a project's files, as the stage checks see them ─────────────────────────
/**
 * Helpers bound to one project's workspace: every path is relative to projects/<id>/. `types` are
 * the run's testing types: for a typed run, `scopeModules` are the knowledge-base modules its stage 3
 * put in scope (each type's scope.json; a combined run takes every module any type put in scope);
 * for Full Coverage they are all of them, as before. `only`: one type of a combined run, for checking
 * the part of a stage that type's agent did.
 */
function ctx(pid, types = [], only = null, plan = 'pro') {
  const keys = typeKeys(types);
  const combined = isCombined(keys);
  const W = workspaceDir(pid);
  const exists = (p) => existsSync(join(W, p));
  const listFiles = (rel, filter = () => true) => {
    const base = join(W, rel);
    if (!existsSync(base)) return [];
    const out = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (!e.name.startsWith('.') && filter(e.name)) out.push(relative(W, p).split(sep).join('/'));
      }
    };
    walk(base);
    return out.sort();
  };
  const readKb = () => JSON.parse(readFileSync(join(W, 'qa', '00-knowledge-base', 'knowledge-base.json'), 'utf8'));
  const kbModules = () => {
    try {
      return readKb().modules.filter((m) => !m.skip);
    } catch {
      return [];
    }
  };
  const read = (file) => readFileSync(join(W, file), 'utf8');
  const countRows = (file, re) => (exists(file) ? read(file).split(/\r?\n/).filter((l) => re.test(l)).length : 0);
  const typecheck = (tsconfig = 'tsconfig.json') => new Promise((done) => {
    execFile(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(W, tsconfig)], { cwd: W, timeout: 180_000, maxBuffer: 8 << 20 }, (err, stdout) => {
      done(err ? { ok: false, output: stdout.split('\n').slice(0, 15).join('\n') } : { ok: true });
    });
  });
  /** Newest modification time (ms) of a file, or of any file under a folder; 0 when absent. */
  const mtime = (rel) => {
    const p = join(W, rel);
    if (!existsSync(p)) return 0;
    if (!statSync(p).isDirectory()) return statSync(p).mtimeMs;
    return listFiles(rel).reduce((m, f) => Math.max(m, statSync(join(W, f)).mtimeMs), 0);
  };
  /** One type's scope.json as its stage 3 wrote it, or { error }. */
  const readScope = (key) => {
    const file = scopeFile(keys, key);
    if (!exists(file)) return { error: `${file} is missing.` };
    try {
      const s = JSON.parse(read(file));
      if (!Array.isArray(s.modules)) return { error: `${file} has no "modules" array.` };
      return s;
    } catch (e) {
      return { error: `${file} does not parse: ${e.message}` };
    }
  };
  /** The modules in scope for one type, or (no key) for the types being checked together. */
  const scopeModules = (key = null) => {
    const wanted = key ? [key] : only ? [only] : keys;
    if (!wanted.length) return kbModules();
    const scopes = wanted.map((k) => [k, readScope(k)]);
    // a scope file that is missing or broken scopes nothing out: every module, as before
    if (scopes.some(([k, s]) => s.error || s.testingType !== k)) return kbModules();
    return kbModules().filter((m) => scopes.some(([, s]) => s.modules.find((x) => x.id === m.id)?.inScope !== false));
  };
  return {
    pid, W, keys, combined, only, plan: planOf(plan), checkTypes: only ? [only] : keys,
    exists, listFiles, mtime, readKb, kbModules, readScope, scopeModules, read, countRows, typecheck, allRuns: () => storeFor(pid).allRuns(), buildCatalogue: () => buildCatalogue(pid),
  };
}

const scopeFile = (keys, key) => `${planDir(keys, key)}/scope.json`;
/** A typed run's planning artifacts (the rules matrix lists TC ids too) are not test cases. */
const TYPED_ARTIFACTS = new Set(Object.values(TESTING_TYPES).map((t) => t.artifact));

/** Every TC row of a plan's case tables, as { id, type } (columns found by header). */
function planRows(text) {
  const rows = [];
  let idAt = -1;
  let typeAt = -1;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('|')) {
      idAt = -1;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (/^(id|test case id)$/i.test(cells[0] ?? '')) {
      idAt = 0;
      typeAt = cells.findIndex((c) => /^(test )?type$/i.test(c));
    } else if (idAt >= 0 && /^TC-/.test(cells[0] ?? '')) rows.push({ id: cells[0], type: typeAt >= 0 ? cells[typeAt] ?? '' : '' });
  }
  return rows;
}

/**
 * What a typed stage 3 must add to one type's plans: scope.json for every module, the type's
 * planning artifact, TC ids with the type prefix and Type values from the type's codes. Null when it
 * holds.
 */
function typedPlanProblem(c, key) {
  const t = typeOf(key);
  if (!t) return null;
  const dir = planDir(c.keys, key);
  const file = scopeFile(c.keys, key);
  const scope = c.readScope(key);
  if (scope.error) return scope.error;
  if (scope.testingType !== t.key) return `${file} says testingType "${scope.testingType}", but this ${c.combined ? 'folder is for' : 'run is'} ${t.label} ("${t.key}").`;
  const unlisted = c.kbModules().filter((m) => !scope.modules.some((x) => x.id === m.id)).map((m) => m.id);
  if (unlisted.length) return `${file} does not list these knowledge-base modules (in scope or not, with a reason): ${unlisted.join(', ')}`;
  if (!c.scopeModules(key).length) return `${file} puts no module in scope.`;
  if (!c.exists(`${dir}/${t.artifact}`)) return `${dir}/${t.artifact} is missing.`;
  const rows = c.scopeModules(key).flatMap((m) => planRows(c.read(`${dir}/${m.id}-test-plan.md`)).map((r) => ({ ...r, module: m.id })));
  const badId = rows.filter((r) => !r.id.startsWith(`TC-${t.prefix}-`));
  if (badId.length) return `Test case ids must start with TC-${t.prefix}-: ${badId.slice(0, 6).map((r) => `${r.id} (${r.module})`).join(', ')}${badId.length > 6 ? ` (+${badId.length - 6} more)` : ''}`;
  const badType = rows.filter((r) => !t.code.test(r.type));
  if (badType.length) return `The Type column must hold a ${t.label} code from the applicability map of ${t.rules}: ${badType.slice(0, 6).map((r) => `${r.id} "${r.type}"`).join(', ')}${badType.length > 6 ? ` (+${badType.length - 6} more)` : ''}`;
  return null;
}

/**
 * outputs: folders the stage writes (shown as its files); check: why it has not passed, or null;
 * counts: the key figures for the card. Every number comes from the files.
 */
export /** Does this test plan hold the case table? Its header names an ID, title, priority, steps and expected result. */
function planTable(text) {
  return text.split(/\r?\n/).some((line) => {
    if (!line.startsWith('|')) return false;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim().toLowerCase());
    const has = (re) => cells.some((c) => re.test(c));
    return /^(id|test case id)$/.test(cells[0] ?? '') && has(/^(test )?title$/) && has(/^priority$/) && has(/^(test )?steps/) && has(/^expected/);
  });
}

/** The Status cell of every TC row of a results file's tables, located by the table's header. */
function resultStatuses(text) {
  const out = [];
  let at = -1;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('|')) {
      at = -1;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (/^(id|test case id)$/i.test(cells[0] ?? '')) at = cells.findIndex((c) => /^status$/i.test(c));
    else if (at >= 0 && /^TC-/.test(cells[0] ?? '')) out.push(cells[at] ?? '');
  }
  return out;
}

const STAGES = [
  {
    n: 1, name: 'BA Agent', title: 'Read and analyze the helper docs and explore the web application', agent: 'ba-explorer',
    outputs: ['qa/01-user-story'],
    async check({ listFiles }) {
      return listFiles('qa/01-user-story', (f) => /^US_.*\.md$/.test(f)).length ? null : 'No user story (qa/01-user-story/US_*.md) was written.';
    },
    counts: ({ listFiles }) => ({ stories: listFiles('qa/01-user-story', (f) => /^US_.*\.md$/.test(f)).length, screenshots: listFiles('qa/01-user-story', (f) => /\.(png|jpe?g)$/i.test(f)).length }),
  },
  {
    n: 2, name: 'BA Agent 2.0', title: 'Create the knowledge base', agent: 'knowledge-base-builder', reviewable: true,
    outputs: ['qa/00-knowledge-base'],
    async check({ exists, readKb }) {
      if (!exists('qa/00-knowledge-base/knowledge-base.md')) return 'knowledge-base.md is missing.';
      let kb;
      try {
        kb = readKb();
      } catch (e) {
        return `knowledge-base.json does not parse: ${e.message}`;
      }
      if (!Array.isArray(kb.modules) || !kb.modules.length) return 'knowledge-base.json has no modules.';
      const bad = kb.modules.filter((m) => !m.id || !/^[a-z0-9-]+$/.test(m.id) || !m.name);
      return bad.length ? `Modules without a valid kebab-case id or a name: ${bad.map((m) => m.id ?? '?').join(', ')}` : null;
    },
    counts: ({ readKb }) => {
      try {
        const kb = readKb();
        return { modules: kb.modules?.length ?? 0, rules: kb.businessRules?.length ?? 0, flows: kb.flows?.length ?? 0, gaps: kb.gaps?.length ?? 0 };
      } catch {
        return {};
      }
    },
  },
  {
    n: 3, name: 'Test Planner Agent', title: 'Create the test plan', agent: 'test-planner', reviewable: true,
    outputs: ['qa/03-test-plan'],
    async check(c) {
      const { exists, read } = c;
      const plansProblem = (dir, modules) => {
        const missing = modules.filter((m) => !exists(`${dir}/${m.id}-test-plan.md`)).map((m) => m.id);
        if (missing.length) return `No test plan in ${dir}/ for: ${missing.join(', ')}`;
        const noTable = modules.filter((m) => !planTable(read(`${dir}/${m.id}-test-plan.md`))).map((m) => m.id);
        if (noTable.length) return `These plans in ${dir}/ lack the test case table (Test Case ID | TC Created Date | Module | Test Title | Description | Test Steps / Steps to Reproduce | Test Data | Expected Result | Actual Result | Status | Priority ...): ${noTable.join(', ')}`;
        return null;
      };
      if (!c.keys.length) return plansProblem('qa/03-test-plan', c.kbModules());
      // each type plans its in-scope modules only, in its own folder, so its scope.json comes first
      for (const key of c.checkTypes) {
        const label = c.combined ? `${typeOf(key).label}: ` : '';
        const scope = c.readScope(key);
        const problem = scope.error ?? plansProblem(planDir(c.keys, key), c.scopeModules(key)) ?? typedPlanProblem(c, key);
        if (problem) return `${label}${problem}`;
      }
      return null;
    },
    counts: ({ listFiles, countRows }) => ({ plans: listFiles('qa/03-test-plan', (f) => f.endsWith('-test-plan.md')).length, cases: listFiles('qa/03-test-plan', (f) => f.endsWith('.md') && !TYPED_ARTIFACTS.has(basename(f))).reduce((n, f) => n + countRows(f, /^\|\s*TC-/), 0) }),
  },
  {
    n: 4, name: 'Human-Like Testing Heuristics', title: 'Perform exploratory testing', agent: 'exploratory-tester', reviewable: true,
    outputs: ['qa/04-exploratory'],
    async check({ listFiles, exists, keys, combined, checkTypes, plan }, stage, project) {
      // a combined run: every type's tester writes its own folder
      const dirs = combined ? checkTypes.map((k) => [resultsDir(keys, k), `${typeOf(k).label}: `]) : [['qa/04-exploratory', '']];
      for (const [dir, label] of dirs) {
        if (!listFiles(dir, (f) => f.endsWith('-results.md')).length) return `${label}No results file (${dir}/<module>-results.md) was written.`;
        if (!exists(`${dir}/summary.md`)) return `${label}${dir}/summary.md is missing.`;
        // Default: screenshots are its only evidence. A stage that passed before this was checked
        // stays passed, so an older run is not reopened by itself.
        if (plan === 'default' && stage?.status !== 'passed') {
          const missing = failedWithoutScreenshot(workspaceDir(project.id), dir);
          if (missing.length) return `${label}${missing.length} failed test case${missing.length === 1 ? ' has' : 's have'} no screenshot: ${missing.join(', ')}. Save each as ${dir}/evidence/<module-id>/<TC-ID>_<short>.png and name it in the Screenshot column.`;
          const bugs = bugsWithoutScreenshot(workspaceDir(project.id), dir);
          if (bugs.length) return `${label}${bugs.length} provisional bug${bugs.length === 1 ? ' has' : 's have'} no screenshot in ${dir}/summary.md: ${bugs.join(', ')}. Name an existing screenshot in the Screenshot column of each.`;
        }
      }
      return null;
    },
    counts: ({ listFiles, read }) => {
      // the Status column is found by its header, so any column order counts the same
      const statuses = listFiles('qa/04-exploratory', (f) => f.endsWith('-results.md')).flatMap((f) => resultStatuses(read(f)));
      const n = (re) => statuses.filter((s) => re.test(s)).length;
      return { passed: n(/^pass/i), failed: n(/^fail/i), blocked: n(/^blocked/i) };
    },
  },
  {
    n: 5, name: 'Test Generator Agent', title: 'Generate automation scripts', agent: 'test-generator',
    outputs: ['tests/e2e', 'src/pages', 'src/components', 'src/fixtures', 'src/data'],
    async check({ listFiles, typecheck }) {
      const specs = listFiles('tests/e2e', (f) => /^\d+-.+\.spec\.ts$/.test(f));
      if (!specs.length) return 'No spec file (tests/e2e/NN-<module>.spec.ts) was written.';
      const tc = await typecheck();
      return tc.ok ? null : `Typecheck fails:\n${tc.output}`;
    },
    counts: async ({ listFiles, buildCatalogue }) => {
      const c = await buildCatalogue();
      return { specs: listFiles('tests/e2e', (f) => /^\d+-.+\.spec\.ts$/.test(f)).length, tests: c.modules.reduce((n, m) => n + m.tests.length, 0), pages: listFiles('src/pages', (f) => f.endsWith('.page.ts')).length - 1 };
    },
  },
  {
    n: 6, name: 'Test Healer Agent', title: 'Execute and heal the automation tests', agent: 'test-healer',
    outputs: ['qa/05-healing'],
    async check({ exists, allRuns, scopeModules: kbModules, listFiles, mtime }, stage) {
      if (!exists('qa/05-healing/healing-log.md')) return 'qa/05-healing/healing-log.md is missing.';
      // whole-module executions only (a re-run that carries results is one): a single-test run
      // says nothing about the rest of its module
      const runs = allRuns().filter((r) => r.startedAt >= (stage.since ?? stage.startedAt ?? 0) && r.status !== 'running' && r.scope === 'module');
      if (!runs.length) return 'No module was executed through the TestNova runner during this stage.';
      // A run counts only when tests really executed: a run that died at start-up (status "error",
      // nothing passed or failed) is not a result, and must never let the later stages report on nothing.
      const executed = (r) => r.status !== 'error' && (r.tests ?? []).some((t) => t.status === 'passed' || t.status === 'failed');
      const missing = kbModules().filter((m) => !runs.some((r) => r.moduleId === m.id && executed(r))).map((m) => m.id);
      if (!missing.length) {
        // a healed script counts only once it has been executed again: results older than the
        // code they report on say nothing about whether the fix works
        const stale = staleModules({ runs: runs.filter(executed), kbModules, listFiles, mtime });
        return stale.length
          ? `Scripts were changed after their module's last execution, so its results do not show whether the fixes work: ${stale.join('; ')}. Re-run these modules through the TestNova runner (POST /runs) and update the healing log.`
          : null;
      }
      const errors = runs.filter((r) => r.status === 'error').map((r) => `${r.id} (${r.moduleId}): ${String(r.errors?.find((e) => String(e).trim()) ?? `exit code ${r.exitCode}`).split('\n')[0].slice(0, 160)}`);
      return `No executed test result for: ${missing.join(', ')}. ${errors.length ? `Runs that could not execute: ${errors.slice(0, 4).join('; ')}${errors.length > 4 ? ` (+${errors.length - 4} more)` : ''}.` : ''} Fix the environment and resume the stage.`;
    },
    counts: ({ allRuns }, stage) => {
      const runs = allRuns().filter((r) => r.startedAt >= (stage.since ?? stage.startedAt ?? 0) && r.status !== 'running' && r.scope === 'module');
      const latest = new Map();
      for (const r of runs) if (!latest.has(r.moduleId)) latest.set(r.moduleId, r);
      const tests = [...latest.values()].flatMap((r) => r.tests);
      return { executions: runs.length, passed: tests.filter((t) => t.status === 'passed').length, failed: tests.filter((t) => t.status === 'failed').length };
    },
  },
  {
    n: 7, name: 'Defect Analysis', title: 'Classify failures and check the web signals', agent: 'defect-analyst',
    outputs: ['qa/06-report'],
    async check({ exists, read }, _stage, project) {
      const base = `qa/06-report/${project.id}-defects`;
      if (!exists(`${base}.json`)) return `${base}.json is missing.`;
      try {
        const d = JSON.parse(read(`${base}.json`));
        if (!Array.isArray(d.defects)) return `${base}.json has no "defects" array.`;
      } catch (e) {
        return `${base}.json does not parse: ${e.message}`;
      }
      // the defect sheet is built here from the JSON, in the one readable format (formats.mjs)
      try {
        await writeDefectSheet(project.id);
      } catch (e) {
        return `${base}.xlsx could not be written: ${e.message}`;
      }
      return exists(`${base}.xlsx`) ? null : `${base}.xlsx is missing.`;
    },
    counts: ({ read }, _stage, project) => {
      try {
        const d = JSON.parse(read(`qa/06-report/${project.id}-defects.json`));
        return { defects: d.defects.length, critical: d.defects.filter((x) => /critical|blocker/i.test(`${x.severity} ${x.priority}`)).length, notDefects: d.notDefects?.length ?? 0 };
      } catch {
        return {};
      }
    },
  },
  {
    n: 8, name: 'QA Report Generator Agent', title: 'Generate the QA test report', agent: 'qa-reporter',
    outputs: ['qa/06-report'],
    async check({ exists, plan }, _stage, project) {
      // the agent writes the narrative (.md); the figures, register, evidence and the .pdf / .xlsx
      // come from TestNova's report engine, the same one the dashboard uses, so they always agree
      if (!exists(`qa/06-report/${project.id}-test-report.md`)) return `qa/06-report/${project.id}-test-report.md is missing.`;
      try {
        const { report } = await writeQaReport(project.id);
        const errors = report.validation.filter((v) => v.level === 'error');
        if (errors.length) return `The report data failed validation: ${errors.map((e) => e.message).join(' ')}`;
        // Default has no automated runs: a report without a single test case would pass for nothing
        if (plan === 'default' && !report.totals.total) return 'The report holds no test cases, so it does not describe the stage 4 testing.';
      } catch (e) {
        return `The QA report could not be generated: ${e.message}`;
      }
      const missing = ['pdf', 'xlsx'].map((x) => `qa/06-report/${project.id}-test-report.${x}`).filter((p) => !exists(p));
      return missing.length ? `Missing: ${missing.join(', ')}` : null;
    },
    counts: ({ listFiles }) => ({ reports: listFiles('qa/06-report', (f) => /-test-report\.(md|pdf|xlsx)$/.test(f)).length }),
  },
];

/**
 * Enterprise, native Android (an Android-only project): the same 8 stages, outputs and checks, run by
 * the Android agents on the connected phone. `phone`: the stage's agent drives the phone through the
 * android_* tools (android-tools.mjs), so TestNova prepares the phone first and holds it for the
 * stage. Stage 6 has no phone tools: its test runs go through the runner, which holds the phone itself.
 */
const ANDROID_STAGES = {
  1: { agent: 'android-explorer', title: 'Read and analyze the helper docs and explore the Android app on the phone', phone: true },
  3: { agent: 'android-test-planner', title: 'Create the Android test plan', phone: true },
  4: { agent: 'android-tester', title: 'Test the app by hand on the phone', phone: true },
  5: {
    agent: 'android-test-generator', title: 'Generate the Mobilewright automation scripts', phone: true,
    outputs: ['tests/e2e', 'src/android'],
    async check({ listFiles, typecheck }) {
      const specs = listFiles('tests/e2e', (f) => /^\d+-.+\.spec\.ts$/.test(f));
      if (!specs.length) return 'No spec file (tests/e2e/NN-<module>.spec.ts) was written.';
      const tc = await typecheck('tsconfig.android.json');
      return tc.ok ? null : `Typecheck fails (tsconfig.android.json):\n${tc.output}`;
    },
    counts: async ({ listFiles, buildCatalogue }) => {
      const c = await buildCatalogue();
      return { specs: listFiles('tests/e2e', (f) => /^\d+-.+\.spec\.ts$/.test(f)).length, tests: c.modules.reduce((n, m) => n + m.tests.length, 0), screens: listFiles('src/android/screens', (f) => f.endsWith('.screen.ts') && f !== 'base.screen.ts').length };
    },
  },
  6: { agent: 'android-test-healer', title: 'Run and heal the Android tests on the phone' },
  7: { title: 'Classify failures and check the app signals' },
};
const androidStage = (def) => ({ ...def, ...(ANDROID_STAGES[def.n] ?? {}), android: true });

const REVIEW_AFTER = new Set(STAGES.filter((s) => s.reviewable).map((s) => s.n));

// ── state ───────────────────────────────────────────────────────────────────
const stateFile = (id) => join(workspaceDir(id), 'pipeline.json');
const logFile = (id, n, attempt) => join(workspaceDir(id), 'logs', `stage-${n}-attempt-${attempt}.jsonl`);

function freshState(id, testingTypes = []) {
  return {
    projectId: id, status: 'idle', pauseForReview: false, startedAt: null, endedAt: null, current: null, engine: null, testingTypes,
    stages: STAGES.map((s) => ({ n: s.n, status: 'waiting', attempt: 0, startedAt: null, endedAt: null, error: null, warning: null, counts: {}, files: [], result: null })),
  };
}
export function loadState(id) {
  if (!isProjectId(id)) return null;
  let state;
  try {
    state = JSON.parse(readFileSync(stateFile(id), 'utf8'));
  } catch {
    return freshState(id);
  }
  // a run saved before combined runs holds one `testingType`: the list it means
  const { testingType, ...rest } = state;
  return { ...rest, testingTypes: typeKeys(state.testingTypes ?? testingType) };
}

/** A stage's checkpoints: its own, and each type's when a combined run split it into parts. */
function clearStageCheckpoints(W, n) {
  clearCheckpoint(W, n);
  for (const key of Object.keys(TESTING_TYPES)) clearCheckpoint(W, `${n}-${key}`);
}
function saveState(state) {
  mkdirSync(workspaceDir(state.projectId), { recursive: true });
  writeFileSync(stateFile(state.projectId), JSON.stringify(state, null, 1));
}

const listeners = new Set();
export const onPipeline = (fn) => listeners.add(fn);
const emit = (event) => {
  for (const fn of listeners) fn(event);
};
function publish(state) {
  saveState(state);
  emit({ type: 'pipeline', pipeline: view(state) });
}

/** Has any stage of this pipeline run (or been skipped)? From then on it keeps its plan and types. */
const started = (state) => state.stages.some((s) => s.status !== 'waiting');
/** The plan a run goes by: its own once it has started (an older run is Pro), else the project's. */
const planForRun = (id, state) => planOf(started(state) ? state.plan : projectView(id)?.plan);

/**
 * A stage's definition as this run sees it: testing types swap the agents of stages 3 and 4; an
 * Android run (Enterprise, Android only) has the Android agents.
 */
const stageOf = (state, n) => (state?.platform === 'android' ? androidStage(STAGES[n - 1]) : resolveStage(STAGES[n - 1], state?.testingTypes));
/** The platform a project's pipeline runs on: 'android' for an Enterprise project that tests Android only. */
const platformOf = (id) => (androidOnly(workspaceDir(id)) ? 'android' : 'web');

/**
 * The state plus each stage's static description, for the page. Before a run has started, the
 * project's testing types decide the agents shown. `pendingTestingType`: the project's types, when
 * they were changed after this run started (Start offers the switch).
 */
export function view(state) {
  if (!state) return null;
  const ran = started(state);
  const project = projectView(state.projectId);
  const wanted = project?.testingTypes ?? [];
  const testingTypes = ran ? typeKeys(state.testingTypes) : wanted;
  const plan = ran ? planOf(state.plan) : planOf(project?.plan);
  const platform = ran ? (state.platform ?? 'web') : platformOf(state.projectId);
  const typed = { ...state, testingTypes, platform };
  return {
    ...typed,
    testingTypeLabel: labelOf(testingTypes),
    pendingTestingType: ran && !sameTypes(wanted, testingTypes) ? { keys: wanted, label: labelOf(wanted) } : null,
    plan,
    // a switch that changes stages; Pro ↔ Enterprise changes none and is applied on the next start
    pendingPlan: ran && project && project.plan !== plan && !sameStages(project.plan, plan) ? project.plan : null,
    execution: state.execution ?? null,
    pendingAi: pendingAi(state),
    executions: listExecutions(state.projectId).map(({ id, label, plan: p, startedAt }) => ({ id, label, plan: p, startedAt })),
    claude: claudeConnection(),
    stages: state.stages.filter((s) => inPlan(plan, s.n)).map((s) => ({ ...s, ...pick(stageOf(typed, s.n)) })),
  };
}
/** What the next retry or continue would run on, when the saved setting differs from this one. */
function pendingAi(state) {
  if (!state.execution) return null;
  try {
    const next = currentChoice();
    return sameChoice(state.execution, next) ? null : aiLabel(next);
  } catch {
    return null;
  }
}
const pick = (d) => ({ name: d.name, title: d.title, agent: d.agent, reviewable: Boolean(d.reviewable), outputs: d.outputs });

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
/**
 * Is a run in this state being driven by some other live TestNova server? Then this process must
 * not touch it. Known by the owner's pid; for a state written before owners were recorded, by its
 * running stage's log still growing.
 */
function ownedElsewhere(state) {
  if (state.status !== 'running') return false;
  if (state.ownerPid && state.ownerPid !== process.pid) return alive(state.ownerPid);
  const s = state.stages.find((x) => x.status === 'running');
  if (!s) return false;
  try {
    return Date.now() - statSync(logFile(state.projectId, s.n, s.attempt)).mtimeMs < 10 * 60_000;
  } catch {
    return false;
  }
}

/** An interrupted run is a failure: the server stopped while a stage was running. */
export function recoverPipeline() {
  for (const id of projectIds()) recoverProject(id);
}

function recoverProject(id) {
  if (!existsSync(stateFile(id))) return;
  const state = loadState(id);
  if (ownedElsewhere(state)) {
    console.log(`pipeline ${id}: stage ${state.current} is being run by another TestNova server (pid ${state.ownerPid ?? 'unknown'}); following it`);
    return;
  }
  let changed = false;
  for (const s of state.stages) {
    if (s.status === 'running') {
      const endedAt = Date.now();
      const error = 'Interrupted: the TestNova server stopped while this stage was running. Retry resumes from the checkpoint; completed work is kept.';
      Object.assign(s, { status: 'failed', endedAt, error, resumable: true, interrupted: true });
      // the part of a combined stage that was running resumes too
      for (const p of s.parts ?? []) if (p.status === 'running') Object.assign(p, { status: 'failed', error, endedAt });
      s.history = [...(s.history ?? []), { attempt: s.attempt, status: 'failed', resumed: Boolean(s.resumed), startedAt: s.startedAt, endedAt, error, cost: null, sessionId: s.sessionId ?? null }].slice(-20);
      changed = true;
    }
  }
  if (state.status === 'running') {
    Object.assign(state, { status: 'failed', current: null, endedAt: Date.now() });
    changed = true;
  }
  if (changed) saveState(state);
}

// ── logs ────────────────────────────────────────────────────────────────────
let secrets = [];
const redact = (text) => {
  let s = String(text ?? '');
  for (const v of secrets) s = s.split(v).join('[redacted]');
  return s;
};
const recent = new Map(); // `${project}:${n}:${attempt}` -> entries
function log(state, n, entry) {
  const stage = state.stages[n - 1];
  const e = { at: Date.now(), ...entry, text: redact(entry.text).slice(0, 4000) };
  const key = `${state.projectId}:${n}:${stage.attempt}`;
  const list = recent.get(key) ?? [];
  list.push(e);
  if (list.length > LOG_KEEP) list.splice(0, list.length - LOG_KEEP);
  recent.set(key, list);
  mkdirSync(join(workspaceDir(state.projectId), 'logs'), { recursive: true });
  appendFileSync(logFile(state.projectId, n, stage.attempt), `${JSON.stringify(e)}\n`);
  emit({ type: 'pipelineLog', projectId: state.projectId, stage: n, attempt: stage.attempt, entry: e });
}
export function stageLog(id, n, attempt) {
  if (!isProjectId(id)) return [];
  const key = `${id}:${n}:${attempt}`;
  if (recent.has(key)) return recent.get(key);
  try {
    return readFileSync(logFile(id, n, attempt), 'utf8').trim().split('\n').filter(Boolean).slice(-LOG_KEEP).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

// ── agents ──────────────────────────────────────────────────────────────────
function agentDefinition(name) {
  const text = readFileSync(join(ROOT, '.claude', 'agents', `${name}.md`), 'utf8');
  const [, front = '', body = text] = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/) ?? [];
  const field = (k) => front.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]?.trim() ?? '';
  const tools = field('tools').split(',').map((t) => t.trim()).filter(Boolean);
  // On Windows Claude Code's shell tool is PowerShell as well as Bash, and agents reach for it.
  // An agent allowed a shell gets both; otherwise "don't ask" mode refuses the call and the stage
  // stalls (stage 6 did exactly this when it tried to call the runner API).
  if (process.platform === 'win32' && tools.includes('Bash') && !tools.includes('PowerShell')) tools.push('PowerShell');
  // Optional reasoning effort (low | medium | high | xhigh | max); anything else is ignored.
  const effort = /^(low|medium|high|xhigh|max)$/.test(field('effort')) ? field('effort') : undefined;
  return { tools, model: field('model') || undefined, effort, body };
}

/** What the stage's agent was asked to run on, kept with the stage and the execution record. */
function noteAi(state, n, def) {
  state.stages[n - 1].ai = { executionId: state.execution?.id ?? null, model: def.model ?? null, effort: def.effort ?? null, reportedModel: null };
}
/** The model the session says it started with. */
function noteReportedModel(state, n, model) {
  const ai = state.stages[n - 1].ai;
  if (ai && model) ai.reportedModel = model;
}

/** The execution's model and effort, taken once and kept until a new execution begins. */
function ensureExecution(state, choice = currentChoice()) {
  state.execution ??= createExecution(state.projectId, { plan: state.plan, testingTypes: state.testingTypes, choice });
}
/**
 * Before a stage runs: when the run was resumed after the setting changed, the rest of it is a new
 * execution on the new setting. Passed stages are kept, and stay recorded against what ran them.
 */
function followSetting(state, choice) {
  if (sameChoice(state.execution, choice)) return;
  state.execution = createExecution(state.projectId, { plan: state.plan, testingTypes: state.testingTypes, choice, continuedFrom: state.execution.id });
}

/** The authorization record a Security run's every stage works under (pipeline rules §1). */
function authorizationLine(testingTypes, authorization) {
  if (!needsAuthorization(testingTypes)) return '';
  if (!authorization) return 'Authorization record: NONE. Do passive analysis only; every active check is Blocked — no authorization recorded.';
  return `Authorization record: confirmed by ${authorization.by} on ${authorization.at}${authorization.reference ? `, reference "${authorization.reference}"` : ''}, for the ${authorization.environment} environment. In-scope origin: ${authorization.scope} only; never contact another host.`;
}

/**
 * A stage's prompt. `stageDef.part` (a type key) when it is one type's agent of a combined stage 3
 * or 4: then the prompt, the modules, the checkpoint and the outputs are that type's.
 */
function stagePrompt(stageDef, project, apiBase, testingTypes = [], authorization = null, plan = 'pro') {
  const part = stageDef.part ?? null;
  // from stage 4 on, a typed run names only the modules its stage 3 put in scope
  const kb = stageDef.n >= 4 ? ctx(project.id, testingTypes, part).scopeModules() : ctx(project.id).kbModules();
  const q = `?project=${encodeURIComponent(project.id)}`;
  const apk = stageDef.android ? listApks(project.id)[0] : null;
  return [
    `You are running stage ${stageDef.n} of the TestNova AI Pipeline: ${stageDef.name} — ${stageDef.title}.`,
    stageDef.android
      ? `Project: "${project.name}" (id ${project.id}), Enterprise plan, a native Android app: ${apk ? `${apk.label ?? apk.packageName} — package ${apk.packageName}, version ${apk.versionName ?? '?'} (${apk.versionCode})` : 'no APK uploaded'}, environment ${project.environment}. It runs on a physical Android phone connected to this PC${stageDef.device ? `: ${stageDef.device}` : ''}. There is no web URL and no browser.`
      : `Project: "${project.name}" (id ${project.id}), ${project.url}, environment ${project.environment}, browsers ${project.browsers.join(', ')}.`,
    stageDef.android ? 'Android rules: prompts/android.md. Read it before anything else: it adds to the master prompt and, where they differ for an app, it wins (screens instead of pages, the phone instead of a browser, the Android conditions instead of the web conditions, Mobilewright instead of the web Page Object Model).' : '',
    stageDef.android && !stageDef.phone && [2, 7, 8].includes(stageDef.n) ? 'This project tests a native Android app, not a web application: where your instructions speak of pages, URLs, browsers, viewports or web signals (console errors, failed requests), read screens, the app, the phone, orientations, and the app signals TestNova records (crashes and "not responding" errors, failure screenshots and the screen\'s element tree). Android executions have no console or network signals: say so instead of reporting them as clean.' : '',
    stageDef.android && stageDef.phone ? 'Phone tools: the mcp__android__* tools in your tool list drive the phone; TestNova installed the build under test on it and holds the phone for this stage. Never use adb or any other way to reach the phone.' : '',
    typePrompt(testingTypes, stageDef.n, part),
    authorizationLine(testingTypes, authorization),
    planPrompt(plan, stageDef.n),
    'Your working directory is this project\'s own workspace. Every path in your instructions is relative to it: where they say `projects/<id>/project.json` or `projects/<id>/knowledge/`, read `project.json` and `knowledge/` here. Write every output inside this directory (qa/, tests/, src/) and never read or change files of another project.',
    'Project file: project.json. Knowledge sources: knowledge/ (sources.json, extracted/, links.json, links/, notes.md). Pipeline rules: prompts/master-prompt.md.',
    `Roles: ${project.roles.map((r) => `${r.name} (this workspace's .env: ${r.key ? `TEST_${r.key.toUpperCase()}_USERNAME/_PASSWORD` : 'TEST_USERNAME/TEST_PASSWORD'})`).join('; ')}.`,
    kb.length ? `Modules from the knowledge base: ${kb.map((m) => `${m.order}. ${m.id}`).join(', ')}.` : '',
    stageDef.n === 6 ? `The TestNova API base URL is ${apiBase}. Every call must name this project with ${q}. Start a module run with POST ${apiBase}/runs${q} and JSON {"moduleId":"<id>"}; poll GET ${apiBase}/runs/<run id>${q} until status is not "running".` : '',
    stageDef.n === 6 && stageDef.android ? 'Android runs: the runner prepares the phone (connected, unlocked, the build under test installed) and holds it for the run; an execution that ends in "error" with a lane reason about the phone (locked, not connected, busy, install failed) is environment. Each test restarts the app, so a module takes longer than on the web: poll every 20 s.' : '',
    stageDef.n === 6 ? `After the first full run of a module, re-run it with JSON {"moduleId":"<id>","rerun":"failed"} (or "rerun": ["<test key>", ...]): TestNova re-runs the failed tests and every test whose code changed, and carries the other results from the module's last full run. When shared code (src/, playwright.config.ts) or the spec's shared part changed, it runs the whole module by itself and says why in "rerun.full". Either way the result is a whole-module execution for the stage check.` : '',
    'Follow your agent instructions and prompts/master-prompt.md exactly. You are running unattended: never ask a question, never wait for input; make the most reasonable choice, and record any assumption or blocker in your output files.',
    `Tools you may use: ${agentDefinition(stageDef.agent).tools.join(', ')}. Any other tool is refused. If a call is refused, do not give up: do the same thing with a permitted tool (for example Bash instead of PowerShell, or the reverse). Record a blocker only when no permitted tool can do it.`,
    'Never write a credential value into any file or message.',
    'Process safety: you run inside the TestNova server\'s process tree. Never stop processes by name or all at once (no `Get-Process node | Stop-Process`, `taskkill /IM`, `pkill`, `killall`, `kill-port`): that kills the server and this stage with it. Stop only a process you started, by its PID. Never run commands in the background and never sleep-wait; run tests in the foreground and bounded (`--global-timeout`, `--max-failures`, `--retries=0`). These rules are enforced: a refused command comes back with the reason.',
    CHECKPOINT_RULES(part ? `${stageDef.n}-${part}` : stageDef.n),
    `Write your outputs under: ${stageDef.outputs.join(', ')}. Finish with a short summary of the files you wrote and the key counts.`,
  ].filter(Boolean).join('\n\n');
}

/**
 * One stage through the Agent SDK. Resolves with { cost, turns, summary } or throws.
 * `prompt` is the full stage prompt, or the resume brief when `resumeSession` restores the
 * previous attempt's conversation. The session id is saved on the stage as soon as it is known,
 * so even a run killed mid-way can be resumed.
 */
async function runWithSdk(state, stageDef, project, apiBase, abort, opts = {}) {
  if (stageDef.android) return runAndroidSdk(state, stageDef, project, apiBase, abort, opts);
  // Live preview (live.mjs): a passive viewer of the agent's browser. It only swaps the MCP server's
  // config for a wrapper that adds a DevTools port; with TESTNOVA_LIVE=0 or a non-Chromium project
  // the MCP server gets the project's own config, as before.
  const liveConfig = await liveBegin(state.projectId, stageDef.n, workspaceDir(state.projectId), project?.browsers);
  try {
    return await runSdkStage(state, stageDef, project, apiBase, abort, { ...opts, liveConfig });
  } finally {
    liveEnd(state.projectId);
  }
}

/**
 * An Android stage (Enterprise, Android only). A phone stage first makes the phone ready (connected,
 * unlocked, the newest APK installed) and opens the phone tools on it for the length of the attempt;
 * the phone is held (locked) meanwhile and freed afterwards, whatever happens.
 */
async function runAndroidSdk(state, stageDef, project, apiBase, abort, opts) {
  if (!stageDef.phone) return runSdkStage(state, stageDef, project, apiBase, abort, { ...opts, mcp: {} });
  const ready = await prepareDevice(state.projectId, { deviceId: state.android?.deviceId ?? null, signal: abort.signal });
  const device = `${ready.device.name}${ready.device.model ? ` (${ready.device.model})` : ''}, Android ${ready.device.androidVersion ?? '?'}`;
  log(state, stageDef.n, { kind: 'system', text: `Phone: ${device}. ${ready.apk.packageName} ${ready.apk.versionName ?? ''} (${ready.apk.versionCode}) ${ready.install === 'kept' ? 'is installed' : ready.install === 'updated' ? `installed over version ${ready.previousVersion}` : 'installed'}.` });
  state.android = { deviceId: ready.device.id, device, packageName: ready.apk.packageName, versionCode: ready.apk.versionCode };
  const session = await androidSession({
    pid: state.projectId, ws: workspaceDir(state.projectId), deviceId: ready.device.id, deviceName: device,
    packageName: ready.apk.packageName, activity: ready.apk.launchableActivity ?? undefined, roles: project.roles ?? [],
  });
  try {
    return await runSdkStage(state, { ...stageDef, device }, project, apiBase, abort, { ...opts, mcp: { android: session.server } });
  } finally {
    await session.close();
  }
}

async function runSdkStage(state, stageDef, project, apiBase, abort, { prompt, resumeSession, liveConfig, holder, mcp = null } = {}) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const W = workspaceDir(state.projectId);
  const def = withAi(agentDefinition(stageDef.agent), state.execution);
  noteAi(state, stageDef.n, def);
  // where the session id is kept: the stage, or the part of a combined stage being run
  const stage = holder ?? state.stages[stageDef.n - 1];
  const headless = process.env.TESTNOVA_HEADED === '1' ? [] : ['--headless'];
  const q = query({
    prompt: prompt ?? stagePrompt(stageDef, project, apiBase, state.testingTypes, state.authorization, state.plan),
    options: {
      cwd: W,
      abortController: abort,
      model: def.model,
      ...(def.effort ? { effort: def.effort } : {}),
      ...(resumeSession ? { resume: resumeSession } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: def.body },
      allowedTools: def.tools,
      disallowedTools: DISALLOWED_TOOLS,
      // headless and unattended: anything the agent definition does not list is refused, not asked
      permissionMode: 'dontAsk',
      settingSources: [],
      // Every shell command passes the process guard (guard.mjs): no broad kills, no long sleeps,
      // no unbounded test runs.
      // A Security run's shell commands also pass the security guard (no scanners, installs or raw
      // network tools aimed at other hosts).
      hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [guardHook(PROTECTED_PIDS(), guardOf(state.testingTypes))] }] },
      // Only the MCP servers below: never the user's own servers or claude.ai cloud connectors
      // (Drive, Docs…), which have no place in an unattended test pipeline.
      strictMcpConfig: true,
      settings: { disableClaudeAiConnectors: true },
      // No background tasks: a backgrounded command ends the agent's turn and the stage then idles
      // (stage 5 attempt 2 did, waking itself with ScheduleWakeup).
      env: agentEnv({ ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }, state.execution),
      // an Android stage brings its own servers (the phone tools, or none); a web stage has the browser
      mcpServers: mcp ?? {
        'playwright-test': {
          type: 'stdio', command: process.execPath,
          args: [join(ROOT, 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server', '-c', liveConfig ?? join(W, 'playwright.config.ts'), ...headless],
          cwd: W,
        },
      },
      stderr: (d) => log(state, stageDef.n, { kind: 'stderr', text: d }),
    },
  });
  let result = null;
  for await (const msg of q) {
    if (msg.type === 'system' && msg.subtype === 'init') {
      noteReportedModel(state, stageDef.n, msg.model);
      log(state, stageDef.n, { kind: 'system', text: `Agent ${stageDef.agent} ${resumeSession ? `resumed session ${resumeSession.slice(0, 8)}` : 'started'} (${msg.model}); MCP: ${(msg.mcp_servers ?? []).map((s) => `${s.name} ${s.status}`).join(', ') || 'none'}` });
      if (msg.session_id && stage.sessionId !== msg.session_id) {
        stage.sessionId = msg.session_id;
        publish(state);
      }
    }
    if (msg.type === 'assistant') {
      for (const block of msg.message.content ?? []) {
        if (block.type === 'text' && block.text.trim()) log(state, stageDef.n, { kind: 'text', text: block.text });
        if (block.type === 'tool_use') log(state, stageDef.n, { kind: 'tool', tool: block.name.replace(/^mcp__playwright-test__/, 'browser:').replace(/^mcp__android__android_/, 'phone:'), text: JSON.stringify(block.input).slice(0, 400) });
      }
    }
    if (msg.type === 'user' && Array.isArray(msg.message?.content)) {
      for (const block of msg.message.content) {
        if (block.type !== 'tool_result') continue;
        const content = Array.isArray(block.content) ? block.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') : String(block.content ?? '');
        if (block.is_error) log(state, stageDef.n, { kind: 'tool-error', text: content.slice(0, 600) });
      }
    }
    if (msg.type === 'result') {
      result = msg;
      log(state, stageDef.n, { kind: 'result', text: `${msg.subtype}${msg.is_error ? ' (error)' : ''} · ${msg.num_turns} turns · $${(msg.total_cost_usd ?? 0).toFixed(2)}${msg.result ? `\n${msg.result}` : ''}` });
      // The first result ends the stage: nothing may keep the session alive after it.
      break;
    }
  }
  if (!result) throw new Error('The agent ended without a result.');
  if (result.subtype !== 'success' || result.is_error) throw new Error(`The agent stopped: ${result.subtype}${result.result ? ` — ${String(result.result).slice(0, 300)}` : ''}`);
  return { cost: result.total_cost_usd ?? null, turns: result.num_turns, summary: String(result.result ?? '').slice(0, 2000) };
}

/** Fallback: `claude -p … --output-format stream-json`, when the SDK cannot be loaded. */
function runWithCli(state, stageDef, project, apiBase, abort, { prompt, resumeSession, holder } = {}) {
  // the phone tools live inside TestNova and reach the agent only through the Agent SDK
  if (stageDef.android) return Promise.reject(new Error('Android stages need the Claude Agent SDK (@anthropic-ai/claude-agent-sdk), which could not be loaded on this PC. Run npm install in the TestNova folder and restart the dashboard.'));
  const def = withAi(agentDefinition(stageDef.agent), state.execution);
  noteAi(state, stageDef.n, def);
  const stage = holder ?? state.stages[stageDef.n - 1];
  const guard = join(ROOT, 'dashboard', 'server', 'guard.mjs');
  // a file rather than inline JSON: quotes do not survive the Windows shell
  const settingsFile = join(workspaceDir(state.projectId), 'logs', 'agent-settings.json');
  mkdirSync(join(workspaceDir(state.projectId), 'logs'), { recursive: true });
  writeFileSync(settingsFile, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `"${process.execPath}" "${guard}"` }] }] } }, null, 1));
  return new Promise((resolve, reject) => {
    const args = ['-p', prompt ?? stagePrompt(stageDef, project, apiBase, state.testingTypes, state.authorization, state.plan), '--output-format', 'stream-json', '--verbose', '--append-system-prompt', def.body, '--allowedTools', def.tools.join(','), '--disallowedTools', DISALLOWED_TOOLS.join(','), '--permission-mode', 'dontAsk', '--settings', settingsFile];
    if (resumeSession) args.push('--resume', resumeSession);
    if (def.model) args.push('--model', def.model);
    // on the command line: a settings file ignores "max" and would send the model's default
    if (def.effort) args.push('--effort', def.effort);
    const env = agentEnv({ ...process.env, TESTNOVA_PROTECT_PIDS: PROTECTED_PIDS().join(','), TESTNOVA_GUARD_MODE: guardOf(state.testingTypes) ?? '', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }, state.execution);
    const child = spawn(process.env.TESTNOVA_CLAUDE_CLI ?? 'claude', args, { cwd: workspaceDir(state.projectId), shell: process.platform === 'win32', signal: abort.signal, env });
    let buf = '';
    let result = null;
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.type === 'system' && msg.subtype === 'init') noteReportedModel(state, stageDef.n, msg.model);
          if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id && stage.sessionId !== msg.session_id) {
            stage.sessionId = msg.session_id;
            publish(state);
          }
          if (msg.type === 'assistant') for (const b of msg.message.content ?? []) {
            if (b.type === 'text') log(state, stageDef.n, { kind: 'text', text: b.text });
            if (b.type === 'tool_use') log(state, stageDef.n, { kind: 'tool', tool: b.name, text: JSON.stringify(b.input).slice(0, 400) });
          }
          if (msg.type === 'result') result = msg;
        } catch {
          // not JSON: ignore
        }
      }
    });
    child.stderr.on('data', (d) => log(state, stageDef.n, { kind: 'stderr', text: String(d) }));
    child.on('error', reject);
    child.on('close', (code) => (result && !result.is_error ? resolve({ cost: result.total_cost_usd ?? null, turns: result.num_turns, summary: String(result.result ?? '') }) : reject(new Error(`claude exited with ${code}`))));
  });
}

let sdkAvailable = null;
async function engine() {
  if (sdkAvailable === null) {
    try {
      await import('@anthropic-ai/claude-agent-sdk');
      sdkAvailable = true;
    } catch {
      sdkAvailable = false;
    }
  }
  return sdkAvailable ? 'sdk' : 'cli';
}

/**
 * Is a Claude account connected for the agents? The SDK and the CLI both use Claude Code's sign-in:
 * an API key or token in the environment, a cloud provider (Bedrock, Vertex, Foundry), the saved
 * sign-in of `claude` (.credentials.json), or a key in Claude Code's settings. connected is null
 * when it cannot be told (macOS keeps the sign-in in the Keychain) or the check is turned off with
 * TESTNOVA_SKIP_CLAUDE_CHECK=1: then nothing is blocked.
 */
export function claudeConnection() {
  const env = process.env;
  if (env.TESTNOVA_SKIP_CLAUDE_CHECK === '1') return { connected: null };
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN) return { connected: true, via: 'environment' };
  if (['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((k) => env[k] && env[k] !== '0')) return { connected: true, via: 'cloud' };
  const base = env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  if (existsSync(join(base, '.credentials.json'))) return { connected: true, via: 'sign-in' };
  try {
    const s = JSON.parse(readFileSync(join(base, 'settings.json'), 'utf8'));
    if (s.apiKeyHelper || s.env?.ANTHROPIC_API_KEY || s.env?.ANTHROPIC_AUTH_TOKEN || s.env?.CLAUDE_CODE_OAUTH_TOKEN) return { connected: true, via: 'settings' };
  } catch {
    // no settings, or not JSON
  }
  try {
    if (readFileSync(join(homedir(), '.claude.json'), 'utf8').includes('"primaryApiKey"')) return { connected: true, via: 'sign-in' };
  } catch {
    // no file
  }
  if (process.platform === 'darwin') return { connected: null };
  return { connected: false };
}

export const CLAUDE_NOT_CONNECTED = 'Claude is not connected, so the AI Pipeline\'s agents cannot run. Connect it once on this PC:\n'
  + '1. Install Claude Code: npm install -g @anthropic-ai/claude-code\n'
  + '2. Run claude in a terminal and sign in with your Claude account (then type /exit).\n'
  + 'Or set ANTHROPIC_API_KEY to an API key and restart the dashboard. Then start the pipeline again.';

/** Refuse to launch an agent when no Claude account is connected (before anything is changed). */
function requireClaude() {
  currentChoice(); // throws when the saved AI settings cannot be used
  if (claudeConnection().connected === false) throw Object.assign(failure(CLAUDE_NOT_CONNECTED), { code: 'CLAUDE_NOT_CONNECTED' });
}

// ── orchestration ───────────────────────────────────────────────────────────
const running = new Map(); // project id -> { state, abort, n }
export const pipelineBusy = (pid) => running.has(pid);
const failure = (message, status = 409) => Object.assign(new Error(message), { status });

async function stageFiles(c, stageDef) {
  return stageDef.outputs.flatMap((o) => c.listFiles(o)).filter((f, i, a) => a.indexOf(f) === i && !f.endsWith('.gitkeep')).slice(0, 300);
}

/** Output files with size and time, for a resume brief. */
function outputDetails(c, def) {
  return def.outputs.flatMap((o) => c.listFiles(o)).filter((f, i, a) => a.indexOf(f) === i && !f.endsWith('.gitkeep')).map((p) => {
    try {
      const s = statSync(join(c.W, p));
      return { path: p, size: s.size, mtime: s.mtimeMs };
    } catch {
      return null;
    }
  }).filter(Boolean).sort((a, b) => a.mtime - b.mtime);
}

/** Does the agent's saved conversation still exist (so the session can be resumed)? */
function sessionExists(W, sessionId) {
  if (!sessionId) return false;
  const base = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  return existsSync(join(base, 'projects', W.replace(/[^a-zA-Z0-9]/g, '-'), `${sessionId}.jsonl`));
}

/** Statuses after which a stage resumes on its next run (rather than starting over). */
const RESUMABLE = new Set(['failed', 'stopped', 'running']);

/**
 * A combined run's stage 3 or 4: each type's agent in turn, each with its own prompt, folder,
 * checkpoint (qa/checkpoints/stage-<n>-<type>.json) and session, recorded in `stage.parts`. On a
 * resume a part that passed is skipped while its outputs still validate, and the part that stopped
 * resumes from its own checkpoint and session. The first part that fails fails the stage.
 */
async function runParts(state, n, parts, { project, apiBase, abort, run, resuming }) {
  const stage = state.stages[n - 1];
  const W = workspaceDir(state.projectId);
  const base = STAGES[n - 1];
  const total = { cost: 0, turns: 0, summary: [] };
  for (const [i, p] of parts.entries()) {
    const rec = stage.parts.find((x) => x.key === p.key);
    const label = typeOf(p.key).label;
    const head = `Part ${i + 1} of ${parts.length}: ${label} (agent ${p.agent})`;
    const pc = ctx(state.projectId, state.testingTypes, p.key, state.plan);
    const cpKey = `${n}-${p.key}`;
    const def = { ...base, ...p, part: p.key, outputs: [n === 3 ? planDir(state.testingTypes, p.key) : resultsDir(state.testingTypes, p.key)] };
    const check = () => base.check(pc, stage, project);

    if (rec.status === 'passed') {
      const problem = await check();
      if (!problem) {
        log(state, n, { kind: 'system', text: `${head}: already done, and its outputs still validate. Skipping it.` });
        continue;
      }
      log(state, n, { kind: 'system', text: `${head}: done before, but its outputs no longer validate (${problem}). Running it again.` });
      rec.status = 'failed';
      rec.error = `Outputs no longer validate: ${problem}`;
    }

    let opts = { holder: rec };
    if (resuming && rec.status !== 'waiting') {
      const cp = readCheckpoint(W, cpKey);
      const assessed = assessCheckpoint(W, cp);
      const problem = await check();
      if (assessed?.allDone && !problem) {
        Object.assign(rec, { status: 'passed', error: null, endedAt: Date.now() });
        log(state, n, { kind: 'system', text: `${head}: checkpoint complete and the outputs validate. Passing it without running the agent again.` });
        publish(state);
        continue;
      }
      const withSession = sessionExists(W, rec.sessionId);
      const facts = { n: cpKey, attempt: stage.attempt, budgetMin: Math.round(STAGE_TIMEOUT_MS / 60_000), prevError: rec.error, cp, assessed, files: outputDetails(pc, def), problem, lastSteps: lastStepsFrom(logFile(state.projectId, n, stage.attempt - 1)) };
      const fresh = `${stagePrompt(def, project, apiBase, state.testingTypes, state.authorization, state.plan)}\n\n${resumeBrief({ ...facts, sessionResumed: false })}`;
      log(state, n, { kind: 'system', text: `${head} — resuming: ${assessed ? `checkpoint ${assessed.done.length} done, ${assessed.inProgress.length} in progress, ${assessed.pending.length} pending` : 'no checkpoint; the files on disk are the record'}; ${withSession ? `restoring session ${rec.sessionId.slice(0, 8)}` : 'new session with a resume brief'}.` });
      opts = withSession ? { holder: rec, prompt: resumeBrief({ ...facts, sessionResumed: true }), resumeSession: rec.sessionId, fallbackPrompt: fresh } : { holder: rec, prompt: fresh };
    } else {
      clearCheckpoint(W, cpKey);
      rec.sessionId = null;
      log(state, n, { kind: 'system', text: head });
    }

    Object.assign(rec, { status: 'running', error: null, startedAt: Date.now(), endedAt: null });
    publish(state);
    try {
      let result;
      try {
        result = await run(state, def, project, apiBase, abort, opts);
      } catch (e) {
        if (!opts.resumeSession || abort.signal.aborted) throw e;
        log(state, n, { kind: 'system', text: `Could not continue the saved session of ${label} (${redact(e.message).slice(0, 200)}). Continuing in a new session with the resume brief.` });
        result = await run(state, def, project, apiBase, abort, { holder: rec, prompt: opts.fallbackPrompt });
      }
      const problem = await check();
      if (problem) throw new Error(`Outputs did not validate: ${problem}`);
      Object.assign(rec, { status: 'passed', result, endedAt: Date.now() });
      log(state, n, { kind: 'system', text: `${head}: outputs validated.` });
      total.cost += result.cost ?? 0;
      total.turns += result.turns ?? 0;
      total.summary.push(`${label}: ${result.summary}`);
    } catch (e) {
      Object.assign(rec, { status: abort.signal.aborted ? 'stopped' : 'failed', error: redact(e.message).slice(0, 2000), endedAt: Date.now() });
      throw e;
    } finally {
      publish(state);
    }
  }
  return { cost: total.cost, turns: total.turns, summary: total.summary.join('\n\n').slice(0, 2000) || 'Every part was already done and its outputs validate.' };
}

async function runStage(state, n, apiBase) {
  const def = stageOf(state, n);
  const stage = state.stages[n - 1];
  const project = projectView(state.projectId);
  const c = ctx(state.projectId, state.testingTypes, null, state.plan);
  const parts = stageParts(state.testingTypes, n);
  ensureWorkspace(state.projectId); // the framework copy, and a fresh master prompt
  const resuming = Boolean(stage.resumable && stage.attempt > 0);
  const prev = { attempt: stage.attempt, error: stage.error, sessionId: stage.sessionId };
  if (!resuming) {
    clearStageCheckpoints(c.W, n); // a fresh run must not pick up an earlier run's progress
    stage.sessionId = null;
    delete stage.ai;
  }
  // a combined stage's parts: kept on a resume (so done parts are skipped), new otherwise
  const sameParts = Array.isArray(stage.parts) && stage.parts.map((p) => p.key).join() === parts.map((p) => p.key).join();
  if (!parts.length) stage.parts = null;
  else if (!resuming || !sameParts) stage.parts = parts.map((p) => ({ key: p.key, agent: p.agent, status: 'waiting', sessionId: null, error: null, result: null, startedAt: null, endedAt: null }));
  // `since`: when this stage's work began, across resumed attempts (stage 6 counts runs from it)
  stage.since = resuming ? (stage.since ?? stage.startedAt) : Date.now();
  Object.assign(stage, { status: 'running', attempt: stage.attempt + 1, startedAt: Date.now(), endedAt: null, error: null, warning: null, result: null, resumable: false, interrupted: false, resumed: resuming });
  state.current = n;
  publish(state);
  const abort = new AbortController();
  running.set(state.projectId, { state, abort, n });
  secrets = secretValues();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, STAGE_TIMEOUT_MS);
  try {
    state.engine = await engine();
    const run = state.engine === 'sdk' ? runWithSdk : runWithCli;
    log(state, n, { kind: 'system', text: `Stage ${n} (${def.name}) attempt ${stage.attempt} via ${state.engine === 'sdk' ? 'Claude Agent SDK' : 'claude CLI'} · ${state.execution?.label ?? 'Agent defaults'}${resuming ? ` — resuming attempt ${prev.attempt}` : ''} · ${labelOf(state.testingTypes)} · agent ${def.agent}` });

    let skipAgent = false;
    let opts = {};
    if (parts.length) {
      // a combined run: one agent per testing type, in turn
      skipAgent = true;
      stage.result = await runParts(state, n, parts, { project, apiBase, abort, run, resuming });
    } else if (resuming) {
      const cp = readCheckpoint(c.W, n);
      const assessed = assessCheckpoint(c.W, cp);
      const problem = await def.check(c, stage, project);
      if (assessed?.allDone && !problem) {
        skipAgent = true;
        log(state, n, { kind: 'system', text: `Checkpoint: all ${assessed.tasks.length} tasks are done and the outputs validate. Passing without running the agent again.` });
        stage.result = { cost: 0, turns: 0, summary: 'Resumed from the checkpoint: every task was already done and the outputs validate.' };
      } else {
        const withSession = sessionExists(c.W, prev.sessionId);
        const facts = { n, attempt: stage.attempt, budgetMin: Math.round(STAGE_TIMEOUT_MS / 60_000), prevError: prev.error, cp, assessed, files: outputDetails(c, def), problem, lastSteps: lastStepsFrom(logFile(state.projectId, n, prev.attempt)) };
        const fresh = `${stagePrompt(def, project, apiBase, state.testingTypes, state.authorization, state.plan)}\n\n${resumeBrief({ ...facts, sessionResumed: false })}`;
        log(state, n, { kind: 'system', text: `Resume: ${assessed ? `checkpoint ${assessed.done.length} done, ${assessed.inProgress.length} in progress, ${assessed.pending.length} pending` : cp?.error ? `checkpoint unreadable (${cp.error})` : 'no checkpoint; the files on disk are the record'}; outputs ${problem ? 'do not validate yet' : 'validate'}; ${withSession ? `restoring session ${prev.sessionId.slice(0, 8)}` : 'new session with a resume brief'}.` });
        opts = withSession ? { prompt: resumeBrief({ ...facts, sessionResumed: true }), resumeSession: prev.sessionId, fallbackPrompt: fresh } : { prompt: fresh };
      }
    }

    if (!skipAgent) {
      try {
        stage.result = await run(state, def, project, apiBase, abort, opts);
      } catch (e) {
        // A restored session can fail to load (too large, or written by another version): then a new
        // session with the same brief, rather than failing the stage.
        if (!opts.resumeSession || abort.signal.aborted) throw e;
        log(state, n, { kind: 'system', text: `Could not continue the saved session (${redact(e.message).slice(0, 200)}). Continuing in a new session with the resume brief.` });
        stage.result = await run(state, def, project, apiBase, abort, { prompt: opts.fallbackPrompt });
      }
    }
    log(state, n, { kind: 'system', text: 'Validating the stage outputs…' });
    const problem = await def.check(c, stage, project);
    stage.files = await stageFiles(c, def);
    stage.counts = await def.counts(c, stage, project);
    if (problem) throw new Error(`Outputs did not validate: ${problem}`);
    stage.status = state.pauseForReview && REVIEW_AFTER.has(n) ? 'review' : 'passed';
    log(state, n, { kind: 'system', text: stage.status === 'review' ? 'Outputs validated. Waiting for your review.' : 'Outputs validated. Stage passed.' });
  } catch (e) {
    // Whatever stopped it, the work on disk and the checkpoint stay: the next run resumes.
    stage.resumable = true;
    if (timedOut) {
      stage.status = 'failed';
      stage.error = `Timed out after ${Math.round(STAGE_TIMEOUT_MS / 60_000)} minutes. Retry resumes from the checkpoint.`;
      log(state, n, { kind: 'error', text: stage.error });
    } else if (abort.signal.aborted) {
      stage.status = 'stopped';
      stage.error = 'Stopped by the user. Retry resumes from the checkpoint.';
    } else {
      stage.status = 'failed';
      stage.error = redact(e.message).slice(0, 2000);
      log(state, n, { kind: 'error', text: stage.error });
    }
    stage.files = await stageFiles(c, def).catch(() => []);
  } finally {
    clearTimeout(timer);
    stage.endedAt = Date.now();
    stage.history = [...(stage.history ?? []), { attempt: stage.attempt, status: stage.status, resumed: resuming, startedAt: stage.startedAt, endedAt: stage.endedAt, error: stage.error, cost: stage.result?.cost ?? null, sessionId: stage.sessionId ?? null }].slice(-20);
    running.delete(state.projectId);
    // a stage passed from its checkpoint without an agent keeps the record of the attempt that did the work
    if (stage.ai?.executionId) recordStage(state.projectId, stage.ai.executionId, n, { ...stage.ai, status: stage.status, at: stage.endedAt });
  }
  publish(state);
  return stage.status;
}

/** Why a passed stage's outputs no longer validate, or null. The project counts as busy meanwhile. */
async function revalidate(state, n) {
  const def = stageOf(state, n);
  const placeholder = { state, abort: new AbortController(), n };
  running.set(state.projectId, placeholder);
  try {
    return await def.check(ctx(state.projectId, state.testingTypes, null, state.plan), state.stages[n - 1], projectView(state.projectId));
  } catch (e) {
    return e.message;
  } finally {
    if (running.get(state.projectId) === placeholder) running.delete(state.projectId);
  }
}

/** Run stages from `from` until one fails, stops or waits for review. */
async function drive(state, from, apiBase) {
  state.status = 'running';
  state.ownerPid = process.pid;
  state.startedAt ??= Date.now();
  state.endedAt = null;
  // read once, here: a change saved while this is running waits for the next retry or continue
  const choice = currentChoice();
  ensureExecution(state, choice);
  publish(state);
  for (let n = from; n <= STAGES.length; n += 1) {
    const s = state.stages[n - 1];
    if (!inPlan(state.plan, n) || s.status === 'skipped') continue;
    if (s.status === 'passed') {
      // A passed stage is skipped only while its outputs still exist and validate; otherwise it
      // resumes, so the later stages never build on missing or broken files.
      const problem = await revalidate(state, n);
      if (!problem) continue;
      Object.assign(s, { status: 'failed', error: `Outputs no longer validate: ${problem}`, resumable: true });
      log(state, n, { kind: 'system', text: `${s.error} Resuming this stage.` });
      // the stages after it were built on these outputs: they run again too
      for (const later of state.stages.slice(n)) {
        if (later.status === 'waiting') continue;
        Object.assign(later, { status: 'waiting', error: null, warning: null, resumable: false, sessionId: null, parts: null });
        clearStageCheckpoints(workspaceDir(state.projectId), later.n);
      }
      publish(state);
    }
    followSetting(state, choice);
    const outcome = await runStage(state, n, apiBase);
    if (outcome === 'review') {
      Object.assign(state, { status: 'paused', current: n });
      return publish(state);
    }
    if (outcome !== 'passed') {
      Object.assign(state, { status: outcome === 'stopped' ? 'stopped' : 'failed', current: n, endedAt: Date.now() });
      return publish(state);
    }
  }
  Object.assign(state, { status: 'completed', current: null, endedAt: Date.now() });
  await buildCatalogue(state.projectId).catch(() => {});
  return publish(state);
}

/**
 * What the project's pipeline can run on. Web projects run the web stages; an Enterprise project
 * that tests native Android only runs the Android stages. Web + Android together waits for the
 * combined pipeline: running only one half would report the project as tested when it is not.
 * `state`: a run that has started keeps its platform; switching needs a restart. Returns the platform.
 */
function requirePlatform(id, state = null) {
  const project = projectView(id);
  const platforms = project?.platforms ?? ['web'];
  if (platforms.includes('android') && platforms.includes('web')) {
    throw Object.assign(failure('This Enterprise project tests Web + Native Android. The combined pipeline (both platforms and the data checks between them) is not available yet. Choose Native Android or Web on the Setup screen to run that platform\'s pipeline.', 409), { code: 'ANDROID_NOT_READY' });
  }
  const platform = platformOf(id);
  if (platform === 'android') {
    if (typeKeys(project.testingTypes).length) throw Object.assign(failure('Native Android runs test Full Coverage. Choose Full Coverage as the testing type on the Setup screen.', 409), { code: 'ANDROID_TESTING_TYPE' });
    if (!listApks(id).length) throw Object.assign(failure('Upload the Android app (APK) on the Setup screen before starting the pipeline.', 409), { code: 'ANDROID_NO_APK' });
  }
  if (state && started(state) && (state.platform ?? 'web') !== platform) {
    throw Object.assign(failure(`This pipeline ran on ${(state.platform ?? 'web') === 'android' ? 'Native Android' : 'the web'}, and the project now tests ${platform === 'android' ? 'Native Android' : 'the web'}. Restart the pipeline to run it on ${platform === 'android' ? 'Native Android' : 'the web'}: the earlier plans, results and scripts move to qa/archive/.`, 409), { code: 'PLATFORM_CHANGED' });
  }
  return platform;
}

function requireProject(id) {
  if (!isProjectId(id)) throw failure('Configure a project on the Setup screen first.');
  const state = loadState(id);
  if (!running.has(id) && ownedElsewhere(state)) {
    throw failure(`Another TestNova server on this PC (pid ${state.ownerPid ?? 'unknown'}) is running this pipeline. Control it from that dashboard, or wait for it to finish.`);
  }
  return state;
}

/**
 * Follow a run that another server process is driving: re-publish its state when pipeline.json
 * changes and relay new log lines as they are appended, so viewers of this server (e.g. through
 * the shared link) see it live. Does nothing for a run this process owns.
 */
export function followForeignRuns() {
  const lastState = new Map();
  const offsets = new Map();
  setInterval(() => {
    for (const id of projectIds()) if (!running.has(id)) follow(id);
  }, 1500);

  function follow(id) {
    if (!existsSync(stateFile(id))) return;
    let text;
    try {
      text = readFileSync(stateFile(id), 'utf8');
    } catch {
      return;
    }
    let state;
    try {
      state = JSON.parse(text);
    } catch {
      return; // mid-write
    }
    if (text !== lastState.get(id)) {
      const first = !lastState.has(id);
      lastState.set(id, text);
      if (!first) emit({ type: 'pipeline', pipeline: view(state) });
    }
    const s = state.stages.find((x) => x.status === 'running');
    if (!s) return;
    const file = logFile(id, s.n, s.attempt);
    if (!existsSync(file)) return;
    const size = statSync(file).size;
    const from = offsets.get(file) ?? size; // start at the end: earlier lines are fetched on demand
    if (size > from) {
      const chunk = readFileSync(file).subarray(from, size).toString('utf8');
      const complete = chunk.slice(0, chunk.lastIndexOf('\n') + 1);
      for (const line of complete.split('\n').filter(Boolean)) {
        try {
          emit({ type: 'pipelineLog', projectId: id, stage: s.n, attempt: s.attempt, entry: JSON.parse(line) });
        } catch {
          // partial line
        }
      }
      offsets.set(file, from + Buffer.byteLength(complete));
    } else offsets.set(file, from);
  }
}

// ── testing type: the project's, fixed when it was created ──────────────────
/** An environment name that means production. Security testing never runs there. */
export const PRODUCTION_ENV = /\b(prod|production|live)\b/i;

/**
 * The project's testing types, checked for this run: each must be available, and Security Testing
 * (alone or combined) needs a non-production environment and the operator's authorization
 * (recorded on the run).
 */
function typeForRun(id, state, { securityAuthorization, actor } = {}) {
  const project = projectView(id);
  const types = project?.testingTypes ?? [];
  const why = unavailable(types);
  if (why) throw failure(why);
  // a run started under some types stays under them; startPipeline switches it first when confirmed
  if (state.stages.some((s) => s.status !== 'waiting') && !sameTypes(state.testingTypes, types)) {
    throw failure(`This pipeline ran as ${labelOf(state.testingTypes)}, but the project is now ${labelOf(types)}. Start the pipeline from the Setup screen or the AI Pipeline page to switch it.`);
  }
  if (needsAuthorization(types)) {
    if (PRODUCTION_ENV.test(project.environment ?? '')) {
      throw failure(`Security Testing never runs against a production environment, and this project's environment is "${project.environment}". Use a QA, UAT or staging environment.`);
    }
    if (!state.authorization) {
      if (securityAuthorization?.confirmed !== true) {
        throw Object.assign(failure('Security Testing needs your confirmation that you are authorized to test this non-production environment.'), { code: 'AUTHORIZATION_REQUIRED' });
      }
      state.authorization = {
        by: String(actor ?? 'This PC').slice(0, 200),
        at: new Date().toISOString(),
        reference: String(securityAuthorization.reference ?? '').trim().slice(0, 300) || null,
        scope: (() => {
          try {
            return new URL(project.url).origin;
          } catch {
            return project.url;
          }
        })(),
        environment: project.environment,
      };
    }
  }
  return types;
}

/** The outputs of stages 3–6 that belong to the run's testing types (stage 7/8 reports and the defect register stay). */
const TYPED_OUTPUTS = [['qa/03-test-plan', '03-test-plan'], ['qa/04-exploratory', '04-exploratory'], ['qa/05-healing', '05-healing'], ['tests/e2e', 'tests-e2e']];

/**
 * Move the plans, results, healing log and specs of a run's testing types to
 * qa/archive/<types>-<time>/ (outside tests/, so Playwright never lists them). The knowledge base,
 * page objects, executions and the defect register are kept. Returns the archive path, or null when
 * there was nothing to move.
 */
function archiveTypedOutputs(id, fromTypes) {
  const W = workspaceDir(id);
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const rel = `qa/archive/${typeKeys(fromTypes).join('-') || 'full-coverage'}-${stamp}`;
  let moved = 0;
  for (const [from, to] of TYPED_OUTPUTS) {
    const src = join(W, from);
    if (!existsSync(src) || !readdirSync(src).length) continue;
    mkdirSync(join(W, rel), { recursive: true });
    try {
      renameSync(src, join(W, rel, to));
      moved += 1;
    } catch (e) {
      throw failure(['EPERM', 'EBUSY', 'EACCES'].includes(e.code)
        ? `Could not archive ${from}: a file in it is open in another program (an editor, a terminal, a running test). Close it and start again.`
        : `Could not archive ${from}: ${e.message}`);
    }
  }
  ensureWorkspace(id); // recreates tests/e2e and the other folders the stages expect
  return moved ? rel : null;
}

/** Switch a run to other testing types: stages 1–2 are kept, stages 3–8 run again for the new types. */
function switchTestingType(state, wanted) {
  const from = typeKeys(state.testingTypes);
  const archive = archiveTypedOutputs(state.projectId, from);
  for (const s of state.stages.slice(2)) {
    Object.assign(s, { status: 'waiting', error: null, warning: null, resumable: false, sessionId: null, parts: null, counts: {}, files: [], result: null });
    clearStageCheckpoints(workspaceDir(state.projectId), s.n);
  }
  state.testingTypes = wanted;
  state.authorization = null; // a Security authorization belongs to the run it was given for
  state.switches = [...(state.switches ?? []), { at: Date.now(), from, to: wanted, archive }].slice(-20);
  Object.assign(state, { status: 'idle', current: null, endedAt: null });
  return archive;
}

/**
 * Switch a run to the project's other plan: stages 1–4 are the same in both and are kept; defect
 * analysis and the report (7, 8) run again, because what they read differs. Nothing is deleted:
 * the automation of an earlier Pro run stays on disk for a switch back.
 */
function switchPlan(state, wanted) {
  const from = planOf(state.plan);
  for (const s of state.stages.slice(6)) {
    Object.assign(s, { status: 'waiting', error: null, warning: null, resumable: false, sessionId: null, parts: null, counts: {}, files: [], result: null });
    clearStageCheckpoints(workspaceDir(state.projectId), s.n);
  }
  recordPlanSwitch(state, from, wanted);
  Object.assign(state, { status: 'idle', current: null, endedAt: null });
}
function recordPlanSwitch(state, from, to) {
  state.plan = to;
  state.planSwitches = [...(state.planSwitches ?? []), { at: Date.now(), from, to }].slice(-20);
}

export function startPipeline(id, { pauseForReview, switchTestingType: confirmSwitch, securityAuthorization, actor } = {}, apiBase) {
  if (running.has(id)) throw failure('This project\'s pipeline is already running.');
  const platform = requirePlatform(id, requireProject(id));
  requireClaude();
  const state = loadState(id);
  state.platform = platform;
  if (typeof pauseForReview === 'boolean') state.pauseForReview = pauseForReview;
  const project = projectView(id);
  const wanted = project?.testingTypes ?? [];
  const plan = planOf(project?.plan);
  const ran = started(state);
  // Pro and Enterprise run the same web stages: moving between them changes no stage
  if (ran && planOf(state.plan) !== plan && sameStages(state.plan, plan)) recordPlanSwitch(state, planOf(state.plan), plan);
  const planChanged = ran && planOf(state.plan) !== plan;
  // a first start, or a switch of plan or testing types, is a new execution; continuing is not
  const newExecution = !ran || planChanged || !sameTypes(state.testingTypes, wanted);
  // `switchTestingType` is the user's confirmation of a switch: of the testing types, the plan, or both
  if (ran && !sameTypes(state.testingTypes, wanted)) {
    // The project's testing types were changed after this pipeline ran: the switch re-runs stages
    // 3–8 for the new types, so the user confirms it first.
    if (confirmSwitch !== true) {
      const span = plan === 'default' ? 'stages 3, 4, 7 and 8' : 'stages 3–8';
      throw Object.assign(failure(`This pipeline ran as ${labelOf(state.testingTypes)}, and the project is now ${labelOf(wanted)}${planChanged ? ` on the ${planName(plan)} plan` : ''}. Starting switches it: ${span} run again for ${labelOf(wanted)}, their current outputs move to qa/archive/, and the knowledge base, executions and defect register are kept.`), { code: 'TESTING_TYPE_CHANGED', detail: { from: typeKeys(state.testingTypes), to: wanted } });
    }
    // everything the new types need (availability, environment, authorization) is checked before
    // anything is archived
    typeForRun(id, freshState(id), { securityAuthorization, actor });
    switchTestingType(state, wanted);
    state.testingTypes = typeForRun(id, state, { securityAuthorization, actor });
    // stages 3–8 are all reset by the types switch, so a plan change needs no reset of its own
    if (planChanged) recordPlanSwitch(state, planOf(state.plan), plan);
    state.plan = plan;
    state.execution = null;
    ensureExecution(state);
    // With review on, the switched run stops at the knowledge-base review before stage 3, so the
    // modules for the new type can be chosen there (stage 2 already passed and would be skipped).
    const kb = state.stages[1];
    if (state.pauseForReview && kb.status === 'passed') {
      kb.status = 'review';
      Object.assign(state, { status: 'paused', current: 2 });
      publish(state);
      return view(state);
    }
  } else {
    if (planChanged && confirmSwitch !== true) {
      const what = plan === 'default'
        ? 'the Test Generator and Test Healer are no longer run, and defect analysis and the report run again from the stage 4 testing'
        : 'the Test Generator and Test Healer run, then defect analysis and the report run again with their results';
      throw Object.assign(failure(`This pipeline ran on the ${planName(state.plan)} plan, and the project is now ${planName(plan)}. Starting switches it: ${what}. Stages 1–4, files on disk and the defect register are kept.`), { code: 'PLAN_CHANGED', detail: { from: planOf(state.plan), to: plan } });
    }
    state.testingTypes = typeForRun(id, state, { securityAuthorization, actor });
    if (planChanged) switchPlan(state, plan);
    state.plan = plan;
    if (newExecution) state.execution = null;
  }
  // Even when every stage shows "passed", Start re-validates them all: a stage that passed on a
  // weaker check (or whose files were removed since) resumes; if all still hold, the run completes
  // at once without running any agent.
  // a stage that failed or stopped (or was interrupted) resumes rather than starting over
  for (const s of state.stages) if (RESUMABLE.has(s.status) && s.attempt > 0) s.resumable = true;
  // from stage 1: passed stages are re-validated (cheap) and skipped while their outputs hold
  drive(state, 1, apiBase).catch((e) => console.error('pipeline', e));
  return view(state);
}

/** A fresh run of everything: earlier outputs stay on disk; the agents overwrite them. */
export function restartPipeline(id, opts, apiBase) {
  if (running.has(id)) throw failure('This project\'s pipeline is already running.');
  requireProject(id);
  const platform = requirePlatform(id);
  requireClaude();
  const prev = loadState(id);
  // a restart is a new run: a fresh authorization for Security Testing
  const state = freshState(id);
  state.platform = platform;
  state.testingTypes = typeForRun(id, state, opts ?? {});
  state.plan = planOf(projectView(id)?.plan);
  // a restart under other types, or on another platform, must not leave the old plans and specs mixed in
  const otherPlatform = (prev.platform ?? 'web') !== platform;
  if ((otherPlatform || !sameTypes(prev.testingTypes, state.testingTypes)) && prev.stages.slice(2).some((s) => s.status !== 'waiting')) {
    const archive = archiveTypedOutputs(id, prev.testingTypes);
    if (archive) state.switches = [...(prev.switches ?? []), { at: Date.now(), from: typeKeys(prev.testingTypes), to: state.testingTypes, archive }].slice(-20);
  }
  state.pauseForReview = typeof opts?.pauseForReview === 'boolean' ? opts.pauseForReview : prev.pauseForReview;
  for (const s of state.stages) {
    s.attempt = prev.stages[s.n - 1]?.attempt ?? 0; // keep attempt numbers unique for logs
    s.history = prev.stages[s.n - 1]?.history ?? [];
    clearStageCheckpoints(workspaceDir(id), s.n); // a restart is a fresh run: no resuming
  }
  drive(state, 1, apiBase).catch((e) => console.error('pipeline', e));
  return view(state);
}

export function stopPipeline(id) {
  if (!running.has(id)) throw failure('This project\'s pipeline is not running.');
  running.get(id).abort.abort();
}

/**
 * Retry one stage. A stage that failed, stopped or was interrupted resumes from its checkpoint and
 * saved session; a passed (or reviewed, or skipped) stage, or `fresh`, runs again from scratch.
 * Only this stage and the ones after it are affected; earlier stages are kept.
 */
/** The run's plan, refusing a stage that plan does not have. */
function requireInPlan(id, state, n) {
  const plan = planForRun(id, state);
  if (!inPlan(plan, n)) throw failure(`Stage ${n} is not part of the ${planName(plan)} plan.`);
  return plan;
}

export function retryStage(id, n, apiBase, { fresh = false } = {}) {
  if (running.has(id)) throw failure('This project\'s pipeline is already running.');
  const state = requireProject(id);
  const s = state.stages[n - 1];
  if (!s) throw failure('Unknown stage', 404);
  state.plan = requireInPlan(id, state, n);
  state.platform = requirePlatform(id, state);
  requireClaude();
  s.resumable = !fresh && RESUMABLE.has(s.status) && s.attempt > 0;
  if (!s.resumable) s.sessionId = null;
  const W = workspaceDir(id);
  for (const later of state.stages.slice(n - 1)) {
    if (later.n > n) {
      // a retried stage invalidates everything after it, including their progress records
      Object.assign(later, { resumable: false, sessionId: null, parts: null });
      clearStageCheckpoints(W, later.n);
    }
    if (later.status !== 'waiting') Object.assign(later, { status: 'waiting', warning: null, ...(later.n > n || !s.resumable ? { error: null } : {}) });
  }
  drive(state, n, apiBase).catch((e) => console.error('pipeline', e));
  return view(state);
}

export function skipStage(id, n) {
  if (running.has(id)) throw failure('Stop the pipeline before skipping a stage.');
  const state = requireProject(id);
  const s = state.stages[n - 1];
  if (!s) throw failure('Unknown stage', 404);
  if (s.status === 'passed') throw failure('This stage has passed; there is nothing to skip.');
  state.plan = requireInPlan(id, state, n);
  Object.assign(s, { status: 'skipped', warning: 'Skipped by the user: later stages run without this stage\'s outputs and may fail or be incomplete.', endedAt: Date.now() });
  if (state.status === 'paused' && state.current === n) state.status = 'idle';
  publish(state);
  return view(state);
}

export function approveStage(id, n, apiBase) {
  if (running.has(id)) throw failure('This project\'s pipeline is already running.');
  const state = requireProject(id);
  const s = state.stages[n - 1];
  if (!s || s.status !== 'review') throw failure('This stage is not waiting for review.');
  state.platform = requirePlatform(id, state);
  requireClaude();
  state.plan = planForRun(id, state);
  s.status = 'passed';
  drive(state, n + 1, apiBase).catch((e) => console.error('pipeline', e));
  return view(state);
}

export function setReview(id, pauseForReview) {
  const state = running.get(id)?.state ?? requireProject(id);
  state.pauseForReview = Boolean(pauseForReview);
  publish(state);
  return view(state);
}

// ── stage files: view, and edit while a stage waits for review ──────────────
const READABLE = /^(qa|tests|src|specs)\//;
export function readStageFile(id, path) {
  if (!isProjectId(id)) throw failure('Unknown project', 404);
  const rel = String(path ?? '').replace(/\\/g, '/');
  if (!READABLE.test(rel) || rel.includes('..') || /(^|\/)\.env/.test(rel)) throw failure('That file is not part of the pipeline outputs.', 403);
  const abs = join(workspaceDir(id), rel);
  if (!existsSync(abs)) throw failure('No such file', 404);
  const size = statSync(abs).size;
  return { path: rel, abs, size };
}

export function writeStageFile(id, path, content) {
  const { path: rel, abs } = readStageFile(id, path);
  const state = requireProject(id);
  const reviewing = state.stages.find((s) => s.status === 'review');
  const def = reviewing && stageOf(state, reviewing.n);
  if (!def || !def.outputs.some((o) => rel.startsWith(`${o}/`))) throw failure('Files can only be edited while their stage is waiting for your review.');
  if (!/\.(md|json|csv|txt)$/.test(rel)) throw failure('Only text outputs (.md, .json, .csv, .txt) can be edited here.');
  if (rel.endsWith('.json')) JSON.parse(content); // refuse a broken JSON before it breaks the next stage
  writeFileSync(abs, content);
  return { path: rel, size: Buffer.byteLength(content) };
}
