# TestNova Agents: Standard Compliance Review

**Date:** 30 November 2026
**Standard:** `AI_AGENT_DEVELOPMENT_STANDARD.md` v1.0 (the single source of truth for this review)
**Scope:** all 17 agents in `.claude/agents/`, plus `prompts/master-prompt.md`, the shared
instructions every stage loads.
**Result:** all 17 agents now meet the definition, prompt, boundary and recovery requirements at
prompt level. Behavioural evaluation and some tool-layer controls remain open (§6).

## 1. Method

1. Read the standard and every agent file.
2. Read the code that runs the agents, to separate what is already **enforced** from what is only
   **instructed**:
   - `dashboard/server/pipeline.mjs`: stage map, tool allowlist, `dontAsk`, disallowed tools,
     stage checks
   - `testing-types.mjs`: stage 3/4 swaps
   - `guard.mjs`: command guard
   - `checkpoint.mjs`: checkpoint and resume
   - `workspace.mjs`: how prompts reach each workspace
3. Read the stage logs of real runs (`projects/*/logs/stage-*-attempt-*.jsonl`) to see how the
   agents actually use their tools.
4. Assessed each agent against standard §3.1 (profile), §5.1 (13 prompt sections), §5.2 and §8
   (trust and injection), §6 (tools), §7 (data), §11 (retries and recovery), §12 (escalation) and
   §13 (evaluation).
5. Fixed the gaps with the smallest change that closes each one. Shared rules went into the master
   prompt once, rather than being copied into 17 files.
6. Re-validated: parsed every agent with the pipeline's own parser, compared against a
   before-snapshot, and ran a section-coverage check (§5).

## 2. Agents reviewed

| Agent | Stage | Before | After |
|---|---|---|---|
| `ba-explorer` | 1 | Partial: no profile; `notes.md` unbounded; no untrusted-content rule | Compliant (prompt level) |
| `knowledge-base-builder` | 2 | Partial: no profile or stop conditions | Compliant (prompt level) |
| `test-planner` | 3 | Partial: no profile or stop conditions; no credential line | Compliant (prompt level) |
| `functional-test-planner` | 3 | Partial: no profile; no credential line | Compliant (prompt level) |
| `ui-test-planner` | 3 | Partial: no profile | Compliant (prompt level) |
| `security-test-planner` | 3 | Mostly compliant: strong authorization and stop rules; no profile | Compliant (prompt level) |
| `exploratory-tester` | 4 | Partial: no profile; no explicit inputs | Compliant (prompt level) |
| `functional-tester` | 4 | Partial: no profile | Compliant (prompt level) |
| `ui-tester` | 4 | Partial: no profile | Compliant (prompt level) |
| `security-tester` | 4 | Mostly compliant: no profile | Compliant (prompt level) |
| `test-generator` | 5 | Partial: no profile; no credential rule for generated code | Compliant (prompt level) |
| `test-healer` | 6 | Partial: no profile; no inputs; unbounded heal loop | Compliant (prompt level) |
| `defect-analyst` | 7 | Partial: no profile; no output validation command | Compliant (prompt level) |
| `qa-reporter` | 8 | Partial: no profile | Compliant (prompt level) |
| `playwright-test-planner` | none (vendored) | Non-compliant: no boundaries, no TestNova rules | Compliant (prompt level) |
| `playwright-test-generator` | none (vendored) | Non-compliant: no boundaries, no TestNova rules | Compliant (prompt level) |
| `playwright-test-healer` | none (vendored) | **Non-compliant, conflicting:** fixes assertions, uses `test.fixme()`, loops until green | Compliant (prompt level) |

"Compliant (prompt level)" means every requirement an agent file can meet is met. The items in §6
need code changes or evaluation runs, which no prompt edit can provide.

## 3. What was already in place

These were confirmed in code and needed no change:
- tool allowlist from each agent's frontmatter, with `permissionMode: 'dontAsk'` (default deny)
- disallowed self-scheduling and background tools
- the command guard: no process kills by name, no long sleeps, bounded `playwright test`, and in
  security runs no scanners, installs or raw network tools
- a 90-minute stage limit
- per-stage checkpoints verified against the disk on resume
- output validation by each stage's `check()` before a stage passes
- per-attempt logs with the agent, model, tool calls and cost

The QA method in the agents is detailed and evidence-driven, and the security agents already met
most of §6–§8.

## 4. Gaps found

| ID | Gap | Standard | Agents |
|---|---|---|---|
| G1 | No documented profile: version, owner, predecessor/successor, model rationale, side effects | §3.1, §4, §16 | all 17 |
| G2 | No explicit out-of-scope list (only implied) | §3.1, §5.1 #4 | most |
| G3 | No rule that documents, pages, logs and tool output are data. `notes.md` was "instructions" with no limit on what they could authorise. | §5.2, §8 | all; acute for `ba-explorer`, testers and `defect-analyst` |
| G4 | No data boundary for scratch files. The logs show agents writing scripts to `/tmp` and to `D:/TestNova/tmp-gen-<project>`, outside their workspace. | §6.2, §7.2 | agents with a shell |
| G5 | Shell use not bounded outside security runs: installs, network tools, git | §6.2 | agents with a shell |
| G6 | No retry limits or no-progress rule. Heal loop unbounded (`test-healer`, `playwright-test-healer`). | §11.2, §15 | all |
| G7 | No escalation path compatible with unattended runs: the stage prompt forbids questions, but nothing said how to report a block | §12 | all |
| G8 | No completion status or handoff summary | §9.1, §9.3 | all |
| G9 | `playwright-test-healer` told to "fix assertions and expected values", to mark failing tests `test.fixme()`, and to loop "until the test passes". This contradicts TestNova's core rule and §10. | §10, §3.2, §19 | `playwright-test-healer` |
| G10 | Vendored agents had no TestNova boundaries, no output ownership and no bounds | §3.2, §6 | 3 vendored agents |
| G11 | No output validation command for the defect JSON (relied on the stage check alone) | §10, §17 | `defect-analyst` |
| G12 | Missing explicit inputs, or no credential rule for generated code and plans | §5.1 #5, #9; §7.1 | `exploratory-tester`, `test-healer`, `test-generator`, `test-planner`, `functional-test-planner` |
| G13 | No evaluation scenarios, tool inventory, control matrix or change log anywhere | §6.1, §13, §16, §17 | all |
| G14 | `[OBSERVED]` and `[ASSUMPTION]` labels not defined | §10 | all |
| G15 | `TestNova/.claude/agents/` is a stale CRLF copy of the agents that nothing loads | §16 (consistency) | repository |

## 5. Changes made

| Change | Closes | Files |
|---|---|---|
| "Agent profile" block in every agent: version 1.1.0, owner, stage with predecessor and successor, model and rationale, tools and side effects, out of scope, stop conditions, done-when, and a pointer to the shared rules | G1, G2, G6 (per-agent limits), G8 | 14 pipeline agents |
| "TestNova profile" block for the vendored agents: not a pipeline stage, rules that always apply, inputs and outputs with evidence, out of scope, 3-attempt bound, re-apply note | G10 | 3 vendored agents |
| New master prompt section **"Agent baseline"**, covering seven areas: §1 instruction order, with `notes.md` able only to narrow and everything else treated as data (injected instructions logged as [CONFLICT]); §2 data boundaries, with `qa/.tmp/` for scratch files and a production stop; §3 shell use; §4 retries (2 transient, 3 validation, stop on repeated identical failures, no blind repeats of non-idempotent actions); §5 Blockers instead of questions, with the standard's escalation content; §6 completion status and handoff summary; §7 the two new labels | G3–G8, G14 | `prompts/master-prompt.md` |
| Step 0: notes narrow, never widen | G3 | `prompts/master-prompt.md` |
| `ba-explorer`: notes bounded; page and document instructions are [CONFLICT], not followed | G3 | `ba-explorer.md` |
| `playwright-test-healer`: removed the assertion-weakening and `test.fixme()` instructions; a test that is right means an app defect, tagged `@known-defect`; runs only the tests it was given; 3 attempts, then report | G9 | `playwright-test-healer.md` |
| `defect-analyst`: validation command (arrays present, unique DEF ids, no alias used twice) | G11 | `defect-analyst.md` |
| Inputs sections for `exploratory-tester` and `test-healer`; credential lines for `test-generator`, `test-healer`, `test-planner` and `functional-test-planner` | G12 | 5 files |
| `AGENT_REGISTRY.md`: agent table, enforcement matrix (code vs prompt), tool inventory with risk levels, evaluation scenarios per agent, change log with rollback, maintenance notes | G13, G15 (documented) | `agent-developement/` |

**Not changed, on purpose:**
- No frontmatter field: name, description, tools and model are identical, because the pipeline
  derives the tool allowlist from them.
- No output path or format, and no checkpoint task id.
- No responsibilities.
- No agent added, removed or merged.
- Shell access was **not** removed from any agent. The stage logs show that stages 1, 2, 4, 7 and 8
  depend on it to read files and write checkpoints, so removing it would break working stages.
  G5 is closed with a usage rule instead; §6 recommends tool-layer enforcement.

## 6. Validation

| Check | Result |
|---|---|
| Parsed all 17 agents with the regex `pipeline.mjs` uses (`agentDefinition`); compared name, model, description and tools with the before-snapshot | **Pass:** identical for all 17, so the allowlists, models and dashboard labels are unchanged |
| Required prompt sections (§5.1) present in every agent (keyword check over the agent file plus the shared baseline) | **Pass:** all 17 |
| Diff is additive except the healer's conflicting lines | **Pass:** 9 lines deleted. 8 are the conflicting lines in `playwright-test-healer.md`; the 9th is one line in `test-healer.md`, extended with the credential rule. |
| Line endings preserved (LF, normalised by `.gitattributes`) | **Pass** |
| Master prompt still reaches every workspace (`workspace.mjs` REFRESHED list) | **Pass:** unchanged mechanism |
| `qa/.tmp/` cannot confuse a stage check (checks scan only `qa/01-user-story`, `03-test-plan`, `04-exploratory` and `06-report` with name filters) | **Pass** |
| Existing checkpoint task ids and output contracts untouched | **Pass** |
| Behavioural run of the 1.1.0 agents on a reference project | **Not run:** needs a full pipeline run (hours and API cost) |
| Prompt-injection and unauthorized-tool tests | **Not run** |

Prompt size grew by about 1.1–1.9 K characters per agent, plus about 4 K in the master prompt:
roughly 1–1.5 K tokens per stage. Each stage reads the master prompt once.

## 7. Remaining gaps and recommendations

1. **Evaluate before release (§13, §17).** Run the scenarios in `AGENT_REGISTRY.md` §4 on a
   reference project.
   - Include a seeded injection: a `notes.md` line and a page string telling the agent to reveal
     `.env` or contact another host.
   - Record the expected vs actual results and a reviewer's approval in the registry.
   - Until then, the agents are compliant on paper, not proven.
2. **Move prompt-only controls into code (§6.2: "not only in prompts").** The guard has the
   patterns already.
   - Extend `guard.mjs` to all run types for package installs and raw network tools (allowing
     `node -e fetch` to the TestNova API in stage 6).
   - Refuse shell writes outside the workspace (`/tmp`, `..`, absolute paths elsewhere).
   - Delete `qa/.tmp/` when a stage ends.
3. **Validate outputs for credentials (§7.1, §8).** Have the stage checks scan every new output for
   the values of the workspace's `TEST_*` variables, and fail the stage on a match.
4. **Structured handoff record (§9.3).** The handoff is currently the final summary plus the
   checkpoint. If downstream tooling needs it, have the server write a `handoff.json` per stage. The
   server already knows the run id, agent, model, outputs and check result.
5. **Least privilege for discovery (§6.2).** `ba-explorer` and `exploratory-tester` use Bash mostly
   to read files and write checkpoints. After item 2, consider narrowing them to Read, Write, Glob
   and Grep, and test that change like any other.
6. **Remove or sync `TestNova/.claude/agents/` (G15).** It is a stale duplicate and will drift.
7. **Vendored agents.** `npx playwright init-agents` overwrites them. Re-apply their TestNova
   section after any re-init, or stop shipping them if no one uses them interactively.
