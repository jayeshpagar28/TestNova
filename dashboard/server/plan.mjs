/**
 * A project's subscription plan and evidence settings (project.json: `plan`, `evidence`).
 *
 * A project saved before these existed has neither field. It reads as Pro with recording on, which
 * is exactly what it did before: the full pipeline, and a video kept for failed tests. A new project
 * starts on Default with recording off.
 *
 * Screenshots of failures are always captured; there is no switch for them.
 */
export const PLANS = ['default', 'pro', 'enterprise'];

export const NEW_PROJECT = { plan: 'default', evidence: { screenshots: true, recording: false } };

/**
 * The pipeline stages each plan runs, in order. Both plans use the same stages, agents and
 * orchestrator; Default leaves out the test automation (5, Test Generator) and its runs (6, Healer).
 */
// Enterprise's web testing is Pro's pipeline; its Android stages are added separately.
const PLAN_STAGES = { default: [1, 2, 3, 4, 7, 8], pro: [1, 2, 3, 4, 5, 6, 7, 8], enterprise: [1, 2, 3, 4, 5, 6, 7, 8] };
export const planStages = (plan) => PLAN_STAGES[planOf(plan)];
export const inPlan = (plan, n) => planStages(plan).includes(n);
const NAMES = { default: 'Default', pro: 'Pro', enterprise: 'Enterprise' };
export const planName = (plan) => NAMES[planOf(plan)];
/** Two plans whose runs go through the same stages: switching between them changes no stage. */
export const sameStages = (a, b) => planStages(a).join() === planStages(b).join();

/**
 * Lines added to a stage's prompt for its plan. The agent files describe the Pro pipeline, so on
 * Default the stages that read automation results are told what to read instead. Pro adds nothing.
 */
export function planPrompt(plan, n) {
  if (plan !== 'default') return '';
  const no = 'Plan: Default. This project runs no test automation: stages 5 and 6 are not part of its pipeline. There are no automated specs, executions or healing log for this run; data/runs/, tests/ and qa/05-healing/ may be empty or hold an earlier run, so do not read or report them. This overrides every instruction (yours, the master prompt and the testing-type rules) that expects them.';
  if (n === 4) {
    return 'Plan: Default. Screenshots are the only evidence this project keeps, so a screenshot is mandatory for every test case with the status Fail, including findings read from the DOM, computed styles, the console or the network (heading order, contrast, missing alerts, redirects): take it with browser_take_screenshot while the failing page is on screen, before you move on. Save it as qa/04-exploratory/evidence/<module-id>/<TC-ID>_<short>.png (in a combined run, under the folder of your testing type) and write that path in the Screenshot column of the row. One screenshot per failed case, even when several cases show the same problem. The same applies to every provisional bug, including one found on a case you pass: its row in the summary.md bug table must name an existing screenshot in a Screenshot column. The stage does not pass while a failed case or a provisional bug has none. When resuming, capture the missing ones by reproducing only those cases.';
  }
  if (n === 7) {
    return [
      no,
      'The record of what was tested is the stage 4 manual testing: every qa/04-exploratory/**/*-results.md and summary.md, with the screenshots under qa/04-exploratory/**/evidence/. Classify every Fail and Blocked case from it; only application defects become defects, the rest go in notDefects. A provisional BUG id that is a real application defect becomes a DEF with that id in aliases; it does not need to reproduce in automation.',
      'In each defect: "module" is the knowledge-base module id of the failed case; "tests" lists the ids of the results rows it explains; "evidence" lists every screenshot of it that exists (from the results rows and from the Screenshot column of the summary.md bug table), as a path relative to this workspace; "executions" is []. Never name a test case or a screenshot that is not in the stage 4 output.',
    ].join(' ');
  }
  if (n === 8) {
    return [
      no,
      'The figures in qa-report.json come from the stage 4 manual results; their "skipped" count is the Blocked cases. In the narrative, report the manual results and the defects; leave out the "Automation story" section, and write "Not in plan" in the Automated column of the acceptance-criteria table.',
    ].join(' ');
  }
  return '';
}

const fail = (message) => Object.assign(new Error(message), { status: 400 });

/** The saved plan; a project without one is Pro. */
export function planOf(raw) {
  return raw === 'default' || raw === 'enterprise' ? raw : 'pro';
}

/** The saved evidence settings; a project without them records, as it always has. */
export const evidenceOf = (raw) => ({ screenshots: true, recording: raw?.recording !== false });

/** A plan sent by the Setup form. */
export function parsePlan(raw) {
  if (!PLANS.includes(raw)) throw fail(`Unknown plan: ${String(raw)}. Choose Default, Pro or Enterprise.`);
  return raw;
}

/** Evidence settings sent by the Setup form. */
export function parseEvidence(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.recording !== 'boolean') throw fail('Screen recording must be on or off.');
  if (raw.screenshots === false) throw fail('Defect screenshots are always captured and cannot be turned off.');
  return { screenshots: true, recording: raw.recording };
}
