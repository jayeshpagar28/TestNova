# TestNova subscription plans (Default and Pro)

Branch: `enhancements` (from commit `c198c9e` on). `main` is unchanged.

## Architecture

Each project has a plan and evidence settings in its `project.json`. There is one pipeline, one set of agents and one orchestrator. The plan only decides which stages run.

- `dashboard/server/plan.mjs` holds the plans, their stage lists, the Default-only prompt lines and the validation of the settings.
- Default's data comes from what its stages write: the test plans, the stage 4 results and the stage 7 defect log.
- A project saved before this change reads as Pro with recording on, which is what it did before. New projects start on Default with recording off.

## Pipeline differences

| # | Stage | Default | Pro |
|---|---|---|---|
| 1 | BA Agent | yes | yes |
| 2 | BA Agent 2.0 | yes | yes |
| 3 | Test Planner | yes | yes |
| 4 | Human-Like Testing Heuristics | yes, screenshot required for each failure and bug | yes |
| 5 | Test Generator | no | yes |
| 6 | Test Healer | no | yes |
| 7 | Defect Analysis | yes, reads stage 4 results | yes |
| 8 | QA Report | yes, reports manual results | yes |

Pro adds no prompt lines. No agent file was changed for the plans.

## Database changes

None. No migration and no Supabase schema change. The two new fields, `plan` and `evidence`, are in `project.json`.

## API changes

- Saving a project accepts `plan` and `evidence`. Changing the plan while the pipeline runs returns 409.
- `GET /api/projects` returns `plan`, stage counts for that plan, and for Default the module and test case counts.
- `GET /api/dashboard` fills the same dashboard from stage results for a Default project.
- `GET /api/module-reports` is new (Default only).
- `GET /api/reports/defects?module=<id>&format=pdf|xlsx` downloads one module's defect report (both plans). Without `format` it is Excel.
- `GET /api/reports/module?module=<id>&format=pdf|xlsx` downloads one module's test report (Default only).

## Frontend changes

- Project Setup: plan choice and an Evidence card. Default shows that screen recording is part of Pro.
- The main dashboard looks the same for both plans, except that Default has no Regression Flow card and no "Run Regression" button.
- Default only: a module page with totals, test cases and defects with screenshots.
- Both plans have the same "Download Report" menu on a module page:

| Download | Default | Pro |
|---|---|---|
| Test Report (PDF, Excel) | the module's human-like testing results | the selected execution |
| Detailed Execution Report | no | the selected execution |
| Defect Report (PDF, Excel) | all defects of the module | all defects of the module |

- A Pro module's defect report can list more defects than the page's "associated defects" count, which only counts defects linked to test results.
- Fixed: a module named like a menu item (for example "dashboard" or "settings") no longer highlights that menu item too.
- Project cards and the switcher count test cases for Default.
- Fixed: the delete button now stays inside its project card.

## Evidence

- Screenshots are always on, with no switch.
- Default: stage 4 does not pass while a failed case or provisional bug has no screenshot.
- Screen recording is Pro only. With it on, videos of failed tests are kept. A single test run is recorded even if it passes.
- Videos belong to their execution and appear as "video" links in the test's details.

## Regression Testing and Execution History (Pro only)

Execution History did nothing before because it was never built: the menu item had no page behind it. Regressions were already saved, one file each in the project's `data/regressions/`, so the page reads those. There is no second history store and no database change.

- Only full regressions are listed. Module runs, single test runs and AI Pipeline runs are not.
- Newest first. Selecting one shows its figures, modules, per-module reports (PDF, Excel, detailed), defects and a link to its test results.
- Status: **Completed** (all passed), **Failed** (all modules ran, with failures), **In Progress**, **Partially Completed** (stopped, interrupted, or a module could not run).
- "Skipped" includes blocked tests. Defects are those linked to the failures as the defect records stand now.
- A new regression never overwrites an earlier record.
- `GET /api/history` is new.
- Default: the menu items, "Run Regression" button, "Start regression" card and Regression Flow card are hidden. `#/regression` and `#/history` redirect to the dashboard.
- Default: the server refuses (403) to start a regression or module run, and to read regressions or history.
- A project cannot be changed to Default while an execution is running. Its earlier records are kept and reappear on Pro.

Additional files: `components/history/HistoryPage.tsx` (new), `App.tsx`, `Sidebar.tsx`, `Topbar.tsx`, `SetupPage.tsx`, `data/api.ts`, `lib/router.ts`, and `server/index.mjs`, `runner.mjs`, `store.mjs`.

Tested on throwaway projects with a local test app: real regressions that failed, completed, were stopped and were started from the button; earlier records and reports staying available; Default access refused; plan and project switching.

## Files changed

Server (`dashboard/server`): `index.mjs`, `knowledge.mjs`, `manual.mjs` (new), `pipeline.mjs`, `plan.mjs` (new), `project.mjs`, `qa-render.mjs`, `qa-report.mjs`, `reports.mjs`, `runner.mjs`, `store.mjs`.

Web (`dashboard/web/src`): `App.tsx`, `ProjectSwitcher.tsx`, `RunSummary.tsx`, `Sidebar.tsx`, `DownloadMenu.tsx` (new), `default/DefaultModulePage.tsx` (new), `default/ScreenshotViewer.tsx` (new), `module/ExecutionSummary.tsx`, `module/ModulePage.tsx`, `pipeline/PipelinePage.tsx`, `report/ReportPage.tsx`, `setup/ProjectList.tsx`, `setup/SetupPage.tsx`, `data/api.ts`, `data/model.ts`, `data/module-reports.ts` (new), `data/projects.ts`, `data/report.ts`, `data/setup.ts`.

## Test results

### Real Default run ("Testing Portal")

Completed. 91 test cases: 74 passed, 10 failed, 7 blocked. All 10 failed cases, all provisional bugs and all 8 defects have screenshots.

### Real Pro run ("Testing Project 2", demo.applitools.com, recording on, 30 Nov 2026)

| Check | Result |
|---|---|
| All 8 stages with their own agents | Passed, each on the first attempt (about 2 hours, 89 minutes of it in the Healer) |
| Executions | 4. Final: Login 26 passed, 6 failed; Account Dashboard 26 passed, 10 failed |
| Every failed test has a video and a screenshot | Yes, in all 4 executions |
| Videos of tests that did not fail | Only 2 tests that failed once and passed on retry |
| Videos play | Opened two from one failed test; both decode |
| Dashboard and module page | Original layout, 68 test cases, 13 open defects, no page errors |
| Defect and test reports (Excel) | Both contain embedded pictures |
| Defects with screenshots | 10 of 13 (see below) |

The three Pro defects without a screenshot:

- DEF-001 (High): sign in accepts any credentials. The tests record this as current behaviour and pass, so no failure screenshot exists.
- DEF-012: a font request returns HTTP 500.
- DEF-013: slow first page load.

### Module downloads (1 Dec 2026)

- All 22 downloads tried from the module menus of the three projects succeeded; PDFs and Excel files with recorded screenshots contain pictures.
- Invalid requests (unknown module, a Pro module test report) are refused.
- The full QA report's content is identical before and after the change.
- PDFs took 6 to 9 seconds one at a time, and up to about 2 minutes on a busy computer. Excel files took seconds.

### Earlier checks

- Recording, with real Playwright runs: off gives no video; on keeps failed tests only; a passing single-test run keeps its video; Default records nothing.
- Isolated tests of plan settings, routing, combined testing types and Default data passed when last run. These scripts are not in the repository.

## Known limitations

- The screenshot requirement applies to Default stage 4 only. Pro was left as it was, so some Pro defects have none.
- Runs finished before the requirement are not reopened. Rerunning a finished stage 4 may only recheck its old files. "M3" still has 10 failed cases and 6 bugs without screenshots.
- The bug screenshot check needs a bug table with a Screenshot column.
- Default cannot record: the browser tool the agents use does not offer video.
- The recording setting does not affect test runs that agents start directly.
- With one retry, a failed test has a video per attempt, and accessibility tests can add a very short second one.
- Excel "All Test Cases" shows blocked Default cases as "Skipped".
- Default's dashboard keeps "Execution Trend" and "Latest Run Summary", which show its human-like testing results.
- Heading and ARIA problems are not visible in a screenshot.
- Not checked: PDF page breaks, light theme, a regression on a real application, and the Supabase mirror.
