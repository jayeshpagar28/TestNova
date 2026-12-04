/**
 * The Claude model and effort level the pipeline's agents run on.
 *
 * One setting for the installation (projects/ai-settings.json, set on the Settings screen). Until it
 * is saved, each agent runs on its own definition's model and effort (.claude/agents/*.md).
 *
 * Every pipeline execution takes a snapshot when it starts and keeps it while it runs. Resuming a
 * stopped run after the setting changed begins a new execution that carries on from the unfinished
 * stage. The snapshots are kept per project (data/ai-executions/<id>.json), so a later change never
 * rewrites what ran before.
 *
 * This is the only list of selectable model ids and effort values.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECTS, workspaceDir } from './workspace.mjs';

export const PROVIDER = { id: 'claude', label: 'Claude' };

export const EFFORTS = [
  { value: 'low', label: 'Low', description: 'Fastest and cheapest. Thinks the least and may miss detail.' },
  { value: 'medium', label: 'Medium', description: 'Balances speed and cost against thoroughness.' },
  { value: 'high', label: 'High', description: 'More thorough. Slower and costs more than Medium.' },
  { value: 'xhigh', label: 'Extra High', description: 'Deeper reasoning for long, multi-step work.' },
  { value: 'max', label: 'Max', description: 'Most thorough, slowest and most expensive. Stages are more likely to hit their time limit.' },
];
const ALL = EFFORTS.map((e) => e.value);

/** `efforts`: the effort levels the model accepts. */
export const MODELS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: ALL },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ALL },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ALL },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ALL },
];

const modelOf = (id) => MODELS.find((m) => m.id === id);
const effortOf = (value) => EFFORTS.find((e) => e.value === value);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

/** Why this is not a configuration TestNova runs, or null. */
function problemWith({ model, effort } = {}) {
  if (!modelOf(model)) return `Unknown Claude model. Choose one of: ${MODELS.map((m) => m.id).join(', ')}.`;
  if (!effortOf(effort)) return `Unknown effort level. Choose one of: ${ALL.join(', ')}.`;
  if (!modelOf(model).efforts.includes(effort)) return `${modelOf(model).label} does not support the ${effortOf(effort).label} effort level.`;
  return null;
}

// ── the saved setting ────────────────────────────────────────────────────────
const settingsFile = () => join(PROJECTS, 'ai-settings.json');

/** null: never saved. { problem }: the file cannot be used. Else the saved setting. */
export function readAiSettings() {
  if (!existsSync(settingsFile())) return null;
  let saved;
  try {
    saved = JSON.parse(readFileSync(settingsFile(), 'utf8'));
  } catch {
    return { problem: 'The saved AI settings cannot be read. Save them again on the Settings screen.' };
  }
  const problem = problemWith(saved ?? {});
  return problem
    ? { problem: `The saved AI settings are not valid. ${problem}` }
    : { provider: PROVIDER.id, model: saved.model, effort: saved.effort, savedAt: saved.savedAt ?? null };
}

export function saveAiSettings(body = {}) {
  if (body.provider !== undefined && body.provider !== PROVIDER.id) throw bad('Claude is the only AI provider.');
  const problem = problemWith(body);
  if (problem) throw bad(problem);
  mkdirSync(PROJECTS, { recursive: true });
  const saved = { provider: PROVIDER.id, model: body.model, effort: body.effort, savedAt: Date.now() };
  writeFileSync(settingsFile(), `${JSON.stringify(saved, null, 2)}\n`);
  return saved;
}

export const aiOptions = () => ({ provider: PROVIDER, models: MODELS, efforts: EFFORTS });

/** What a new execution would run on. Throws when the saved file is unusable: never guess. */
export function currentChoice() {
  const saved = readAiSettings();
  if (saved?.problem) throw bad(saved.problem, 409);
  return saved
    ? { source: 'settings', provider: PROVIDER.id, model: saved.model, effort: saved.effort }
    : { source: 'agents', provider: PROVIDER.id, model: null, effort: null };
}

export const sameChoice = (a, b) => Boolean(a && b) && a.model === b.model && a.effort === b.effort;

/** "Claude Opus 5.5 · Extra High effort"; "Agent defaults" when nothing was chosen. */
export function aiLabel({ source, model, effort } = {}) {
  if (source === 'agents') return 'Agent defaults';
  return `${PROVIDER.label} ${modelOf(model)?.label ?? model} · ${effortOf(effort)?.label ?? effort} effort`;
}

/** The agent definition as this execution runs it: the chosen model and effort replace its own. */
export const withAi = (def, execution) => (execution?.source === 'settings' ? { ...def, model: execution.model, effort: execution.effort } : def);

/** The environment for an agent process: variables that would override a chosen setting are removed. */
export function agentEnv(env, execution) {
  if (execution?.source !== 'settings') return env;
  const { CLAUDE_CODE_EFFORT_LEVEL, CLAUDE_EFFORT, ...rest } = env;
  return rest;
}

// ── execution snapshots ──────────────────────────────────────────────────────
const executionsDir = (pid) => join(workspaceDir(pid), 'data', 'ai-executions');
const writeExecution = (pid, record) => {
  mkdirSync(executionsDir(pid), { recursive: true });
  writeFileSync(join(executionsDir(pid), `${record.id}.json`), JSON.stringify(record, null, 1));
};

/** Newest first. */
export function listExecutions(pid) {
  if (!existsSync(executionsDir(pid))) return [];
  return readdirSync(executionsDir(pid)).filter((f) => f.endsWith('.json')).flatMap((f) => {
    try {
      return [JSON.parse(readFileSync(join(executionsDir(pid), f), 'utf8'))];
    } catch {
      return [];
    }
  }).sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
}

/** Snapshot a choice for an execution that is starting now. `continuedFrom`: the run it carries on. */
export function createExecution(pid, { plan, testingTypes = [], choice = currentChoice(), continuedFrom = null }) {
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const base = `PL-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  let id = base;
  for (let n = 2; existsSync(join(executionsDir(pid), `${id}.json`)); n += 1) id = `${base}-${n}`;
  const snapshot = { id, ...choice, label: aiLabel(choice), plan, startedAt: now.getTime(), ...(continuedFrom ? { continuedFrom } : {}) };
  writeExecution(pid, { ...snapshot, testingTypes, stages: {} });
  return snapshot;
}

/** Note what one stage of an execution ran on. The execution's own settings are never changed. */
export function recordStage(pid, executionId, n, entry) {
  const record = listExecutions(pid).find((e) => e.id === executionId);
  if (!record) return;
  record.stages[n] = entry;
  writeExecution(pid, record);
}

/**
 * What produced the testing a report shows: for each of stages 1–7, the newest execution in which
 * it passed (that run wrote the files on disk). "Not recorded" when no execution has recorded one.
 */
export function testingAi(pid) {
  const executions = listExecutions(pid);
  const groups = new Map();
  for (let n = 1; n <= 7; n += 1) {
    const e = executions.find((x) => ['passed', 'review'].includes(x.stages?.[n]?.status));
    if (!e) continue;
    const text = `${aiLabel(e)} (${e.id})`;
    groups.set(text, [...(groups.get(text) ?? []), n]);
  }
  if (!groups.size) return 'Not recorded';
  if (groups.size === 1) return [...groups.keys()][0];
  return [...groups].map(([text, stages]) => `Stage${stages.length > 1 ? 's' : ''} ${stages.join(', ')}: ${text}`).join('; ');
}
