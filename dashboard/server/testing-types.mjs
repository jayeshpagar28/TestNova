/**
 * Testing types: what a project tests. Chosen when the project is created (project.json
 * `testingTypes`, a list of keys; older projects hold a single `testingType`), and recorded on each
 * pipeline run. Changing an existing project's types makes its next start switch the run
 * (pipeline.mjs: stages 3–8 again, old outputs archived).
 *
 * No type (an empty list) is "Full Coverage (Current Behaviour)": the eight standard agents and
 * prompts/master-prompt.md, as before (every project created before testing types existed). It is
 * never combined with another type.
 * One type swaps the stage 3 and 4 agents for its dedicated ones and scopes stages 3 to 8 to its own
 * activities through the type's standard and pipeline rules (prompts/testing-types/<dir>/, one
 * "Stage N" section per stage). Stages 1–2 (exploring the application, building the knowledge base)
 * are the same for every type.
 * Several types make a combined run: stages 3 and 4 run each type's own agent in turn, each writing
 * under its own folder (qa/03-test-plan/<key>/, qa/04-exploratory/<key>/) so they never overwrite
 * one another; stages 5–8 then cover every type at once, each test keeping its type's id prefix and tag.
 */

export const FULL_COVERAGE = {
  key: null,
  label: 'Full Coverage (Current Behaviour)',
  standard: 'prompts/testing-types/full-coverage/TestNova_Full_Coverage_Testing_Standard.md',
};

export const TESTING_TYPES = {
  ui: {
    key: 'ui', label: 'UI Testing', prefix: 'UI', tag: '@ui', code: /^UI-2\.\d+\b/,
    standard: 'prompts/testing-types/ui/TestNova_UI_Testing_Standard.md',
    rules: 'prompts/testing-types/ui/TestNova_UI_Pipeline_Rules.md',
    // the type's planning artifact, inside the type's plan folder (planDir)
    artifact: 'ui-inventory.md',
    stages: {
      3: { agent: 'ui-test-planner', name: 'UI Test Planner Agent', title: 'Create the UI test plan' },
      4: { agent: 'ui-tester', name: 'UI Testing', title: 'Perform UI testing in a real browser' },
    },
    available: true,
  },
  functional: {
    key: 'functional', label: 'Functional Testing', prefix: 'FN', tag: '@functional', code: /^FN-2\.\d+\b/,
    standard: 'prompts/testing-types/functional/TestNova_Functional_Testing_Standard.md',
    rules: 'prompts/testing-types/functional/TestNova_Functional_Pipeline_Rules.md',
    // the type's planning artifact, inside the type's plan folder (planDir)
    artifact: 'rules-matrix.md',
    stages: {
      3: { agent: 'functional-test-planner', name: 'Functional Test Planner Agent', title: 'Create the functional test plan' },
      4: { agent: 'functional-tester', name: 'Functional Testing', title: 'Perform functional testing in a real browser' },
    },
    available: true,
  },
  security: {
    key: 'security', label: 'Security Testing', prefix: 'SEC', tag: '@security', code: /^SEC-(A\d{2}|API)\b/,
    standard: 'prompts/testing-types/security/TestNova_Security_Testing_Standard.md',
    rules: 'prompts/testing-types/security/TestNova_Security_Pipeline_Rules.md',
    // the type's planning artifact, inside the type's plan folder (planDir)
    artifact: 'attack-surface.md',
    stages: {
      3: { agent: 'security-test-planner', name: 'Security Test Planner Agent', title: 'Map the attack surface and plan the security tests' },
      4: { agent: 'security-tester', name: 'Security Testing', title: 'Perform safe security testing in a real browser' },
    },
    requiresAuthorization: true,
    // shell commands of a Security run pass guard.mjs in "security" mode
    guard: 'security',
    available: true,
  },
};

/** The type's definition, or null for Full Coverage (and for anything unknown). */
export const typeOf = (key) => (key && Object.hasOwn(TESTING_TYPES, key) ? TESTING_TYPES[key] : null);

/**
 * A run's or project's testing types as a list of known keys in a fixed order (UI, Functional,
 * Security), from a list or from the single key older project.json and pipeline.json files hold.
 * An empty list is Full Coverage. Unknown keys are dropped.
 */
export function typeKeys(raw) {
  const given = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Object.keys(TESTING_TYPES).filter((k) => given.includes(k));
}
export const sameTypes = (a, b) => typeKeys(a).join() === typeKeys(b).join();
/** Several types share the run: stages 3–4 run once per type, each in its own folders. */
export const isCombined = (keys) => typeKeys(keys).length > 1;
export const labelOf = (keys) => {
  const k = typeKeys(keys);
  return k.length ? k.map((x) => TESTING_TYPES[x].label).join(' + ') : FULL_COVERAGE.label;
};

/** Where one type's plans (stage 3) and manual results (stage 4) live in this run. */
export const planDir = (keys, key) => (isCombined(keys) ? `qa/03-test-plan/${key}` : 'qa/03-test-plan');
export const resultsDir = (keys, key) => (isCombined(keys) ? `qa/04-exploratory/${key}` : 'qa/04-exploratory');

/** The shell guard of a run: the strictest any of its types asks for. */
export const guardOf = (keys) => typeKeys(keys).map((k) => TESTING_TYPES[k].guard).find(Boolean) ?? null;
export const needsAuthorization = (keys) => typeKeys(keys).some((k) => TESTING_TYPES[k].requiresAuthorization);

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * What project.json may hold: a list of type keys (or one key, or nothing, as older forms send).
 * Empty is Full Coverage; Full Coverage ("full" or null) cannot be combined with a type.
 */
export function parseTestingTypes(raw) {
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const given = list.map((x) => (x === null || x === '' ? 'full' : x));
  for (const x of given) {
    if (x !== 'full' && !(typeof x === 'string' && typeOf(x))) {
      throw invalid(`Unknown testing type "${x}". Choose Full Coverage, or one or more of ${Object.values(TESTING_TYPES).map((t) => t.label).join(', ')}.`);
    }
  }
  const keys = typeKeys(given);
  if (keys.length && given.includes('full')) {
    throw invalid('Full Coverage already covers everything, so it cannot be combined with another testing type. Choose Full Coverage alone, or the testing types you need.');
  }
  return keys;
}

/** Why these types cannot run yet, or null. */
export function unavailable(keys) {
  const off = typeKeys(keys).map(typeOf).filter((t) => !t.available);
  if (!off.length) return null;
  return `${off.map((t) => t.label).join(', ')} ${off.length > 1 ? 'are' : 'is'} not available yet: a type is enabled once it has been validated with a measured run.`;
}

/**
 * A stage as this run sees it: Full Coverage keeps the standard definition unchanged; one type
 * replaces the agent, name and title of the stages it owns. A combined run names every type's agent
 * on stages 3–4 (they run in turn: see stageParts). check/counts/outputs are kept.
 */
export function resolveStage(def, keys) {
  const k = typeKeys(keys);
  const own = k.map((x) => TESTING_TYPES[x].stages[def.n]).filter(Boolean);
  if (!own.length) return def;
  if (own.length === 1) return { ...def, ...own[0] };
  return {
    ...def,
    agent: own.map((o) => o.agent).join(' + '),
    name: def.n === 3 ? 'Test Planner Agents' : 'Testing Agents',
    title: `${def.n === 3 ? 'Create the test plans' : 'Perform the testing'} for ${labelOf(k)}`,
  };
}

/** The agents a combined run's stage runs in turn, one per type ({ key, agent, name, title }); [] when the stage has one agent. */
export function stageParts(keys, n) {
  if (!isCombined(keys)) return [];
  return typeKeys(keys).filter((k) => TESTING_TYPES[k].stages[n]).map((k) => ({ key: k, ...TESTING_TYPES[k].stages[n] }));
}

/** One type's instruction lines, alone or as one agent's part of a combined stage. */
function oneType(t, n, keys) {
  const combined = isCombined(keys);
  const plans = planDir(keys, t.key);
  const results = resultsDir(keys, t.key);
  const what = t.label.replace(/ Testing$/, '').toLowerCase();
  return [
    combined
      ? `Testing type of this step: ${t.label}. The run combines ${labelOf(keys)}, and another agent does each of the other types, so this step tests ${what} only.`
      : `Testing type: ${t.label}. This run tests ${what} only.`,
    `Your instructions for it, in this order of authority: ${t.standard} (the standard), then ${t.rules} (the TestNova pipeline rules: read its applicability map and its "Stage ${n}" section). Where they and prompts/master-prompt.md differ on what to cover, they win; the master prompt still governs file formats, evidence tags, checkpoints, safety and credentials. Never plan, run or report a category the applicability map marks Not tested; list it as a limitation.`,
    combined && n === 3
      ? `Folder of this type (the run combines several types, so each has its own): write everything this stage produces for ${t.label} under ${plans}/ instead of qa/03-test-plan/ — scope.json, ${t.artifact} and every <module-id>-test-plan.md. Wherever your instructions or the rules name a path under qa/03-test-plan/, use ${plans}/ in its place. Never write to or change another type's folder.`
      : '',
    combined && n === 4
      ? `Folder of this type (the run combines several types, so each has its own): read the plans and scope.json from ${plans}/, and write everything this stage produces for ${t.label} under ${results}/ instead of qa/04-exploratory/ — every <module-id>-results.md, summary.md and evidence/. Wherever your instructions or the rules name a path under qa/03-test-plan/ or qa/04-exploratory/, use ${plans}/ or ${results}/ in its place. Never write to or change another type's folder.`
      : '',
    n >= 4 ? `Modules in scope for this testing type: ${plans}/scope.json. Work on those modules only.` : '',
    n >= 5 ? `Test case ids carry the type prefix (TC-${t.prefix}-<MODULE>-NNN); every automated test title carries the ${t.tag} tag.` : '',
  ].filter(Boolean);
}

/**
 * The lines a typed run adds to every stage prompt; Full Coverage gets one pointer to its standard.
 * `part`: the type key when the prompt is for one type's agent of a combined stage 3 or 4.
 */
export function typePrompt(keys, n, part = null) {
  const k = typeKeys(keys);
  // stages 1–2 are the same for every testing type: no type instructions there
  if (k.length && n <= 2) return '';
  if (!k.length) {
    return `Testing type: ${FULL_COVERAGE.label}. The scope and limits of this run are in ${FULL_COVERAGE.standard}; prompts/master-prompt.md remains your execution instruction.`;
  }
  if (part || k.length === 1) return oneType(TESTING_TYPES[part ?? k[0]], n, k).join('\n');

  // a combined run's stages 5–8: one agent covers every type
  const types = k.map((x) => TESTING_TYPES[x]);
  return [
    `Testing types: ${labelOf(k)}. This is a combined run: it tests each of these types, and nothing outside them. Your work covers all of them together.`,
    `Each type has its own instructions, in this order of authority: its standard, then its TestNova pipeline rules (read the applicability map and the "Stage ${n}" section). They govern that type's test cases, findings and report sections. Where they and prompts/master-prompt.md differ on what to cover, they win; the master prompt still governs file formats, evidence tags, checkpoints, safety and credentials. Never plan, run or report a category a type's applicability map marks Not tested for that type; list it as a limitation.`,
    ...types.map((t) => `- ${t.label}: ${t.standard}, then ${t.rules}. Plans and scope: ${planDir(k, t.key)}/ (scope.json, ${t.artifact}, <module-id>-test-plan.md). Manual results: ${resultsDir(k, t.key)}/. Test case ids TC-${t.prefix}-<MODULE>-NNN; automated test titles carry the ${t.tag} tag.`),
    'Each type has its own folders, listed above, in place of the single qa/03-test-plan/ and qa/04-exploratory/ your instructions name: read all of them. Modules in scope: every module that at least one type\'s scope.json puts in scope; for each module, cover the types that put it in scope.',
    n >= 5 ? 'Keep every test in its own type: its id keeps the type prefix and its title the type tag, even when two types test the same screen. One spec file per module (tests/e2e/NN-<module>.spec.ts) holds the tests of every type for that module.' : '',
    n >= 7 ? 'Every defect and finding records the testingType of the test or check it came from, so each type can be reported on by itself as well as together.' : '',
  ].filter(Boolean).join('\n');
}

/** A test's testing type, from its tag or its TC id prefix; null when it has neither. */
export function testTypeOf(title, tags = []) {
  for (const t of Object.values(TESTING_TYPES)) {
    if (tags.includes(t.tag) || new RegExp(`(^|\\s)${t.tag}\\b`).test(title) || new RegExp(`\\bTC-${t.prefix}-`).test(title)) return t.key;
  }
  return null;
}

/** For the Setup screen: every option, Full Coverage first (it is exclusive; the others combine). */
export const testingTypeOptions = () => [
  { key: null, label: FULL_COVERAGE.label, available: true },
  ...Object.values(TESTING_TYPES).map((t) => ({ key: t.key, label: t.label, available: t.available })),
];
