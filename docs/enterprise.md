# Enterprise plan: native Android testing

The Enterprise plan adds testing of a native Android app (APK) on a physical Android phone connected to the PC that hosts TestNova. Default and Pro are unchanged.

Not supported: iOS, mobile web, emulators and cloud device farms.

## Status

| Part | State |
|---|---|
| Plan, platforms, APK upload | Done |
| Device detection, device check (install, launch, evidence) | Done |
| AI Pipeline and test runs for Android-only projects | Done; a full AI run against a real app is not yet verified |
| Web + Android together, Web ↔ Android data-sync checks | Not built: starting the pipeline is refused (`ANDROID_NOT_READY`) |
| Enterprise dashboard, unified Web + Android report | Not built |

## Project setup

On **Setup → New project**, choose the Enterprise plan and the platforms: **Web**, **Native Android**, or both.

- An Android-only project needs no URL or browser.
- Choose the APK before creating the project. It is uploaded after the project is saved. Later builds can be uploaded on the project's Setup screen.
- Uploads must be a signed `.apk` file, up to 500 MB. An `.aab` bundle cannot be installed directly.
- TestNova reads the APK's package, version, SDK levels, launch activity and signature. It keeps every uploaded version, and the newest is used.
- The device check card lists connected phones. It can install the app, launch it, and keep a screenshot and video as evidence.

## The phone

- Connect it by USB with USB debugging on. Only physical phones are used.
- The phone must be awake and unlocked. TestNova never enters a PIN or bypasses the lock. Developer options → **Stay awake** keeps the screen on while the phone charges.
- Before each AI stage and each test run, TestNova installs the newest uploaded build if a different version is on the phone, using `adb install -r` so the app's data is kept.
- An install that would need an uninstall first (a downgrade, or a different signature) fails with Android's reason and advice. TestNova never uninstalls an app, clears data or downgrades.
- One stage or run uses a phone at a time. Others are refused as busy.
- Stop cancels phone preparation, including an install in progress.

## AI Pipeline (Android-only projects)

| Stage | Agent |
|---|---|
| 1 BA Agent | `android-explorer` (phone) |
| 2 Knowledge base | `knowledge-base-builder` |
| 3 Test plan | `android-test-planner` (phone, read-mostly) |
| 4 Manual testing | `android-tester` (phone) |
| 5 Automation | `android-test-generator` (phone, verifies locators; runs no tests) |
| 6 Heal | `android-test-healer` (runs tests through the TestNova runner; no phone tools) |
| 7 Defect analysis | `defect-analyst` |
| 8 QA report | `qa-reporter` |

- Android projects use Full Coverage only. A typed testing type is refused (`ANDROID_TESTING_TYPE`).
- The pipeline needs the Claude Agent SDK; the `claude` command-line fallback is refused for Android stages.
- Changing a project's platforms after the pipeline started is refused (`PLATFORM_CHANGED`) until it is restarted.
- The rules for the Android agents are in `prompts/android.md`.

### Phone tools

The agents control the phone through an in-process MCP server (`dashboard/server/android-tools.mjs`), whose tools are named `mcp__android__android_*`:

- See the screen's elements, and take screenshots (saved only under `qa/`).
- Tap, type, swipe, and press system buttons. Power and Lock are not available.
- Launch or close the app under test, rotate the screen, wait.
- Log in with `android_type_login`, which types a role's login from `.env`. The value is never returned to the AI or written to logs.

Each action first checks that the phone is still unlocked. When a stage ends, the phone is returned to portrait and freed.

The process guard refuses `adb`, `mobilecli`, the `mobilewright` command and Android test runs from an agent's shell. Tests run only through the TestNova runner.

## Test scripts

A project with Android gets a Mobilewright framework copied from `scaffold/android/`:

- `android.config.ts`: the Mobilewright config (real device, one worker, retries 1).
- `tsconfig.android.json`: typecheck for the Android code.
- `src/android/`: the `test` fixtures, screen objects, and a preflight check.
- Specs: `tests/e2e/NN-<module>.spec.ts`, as for web.

For an Android-only project, the catalogue and the runner use `android.config.ts`. A run uses the phone; a failed test keeps a screenshot, the screen's element tree (JSON) and a video. Reports name the app and version in place of a URL.

Mobilewright telemetry is turned off for the TestNova server (`MOBILEWRIGHT_DISABLE_TELEMETRY`, `DO_NOT_TRACK`).

## Packages

`mobilewright`, `@mobilewright/driver-mobilecli` and `@mobilewright/test`, pinned at 1.0.1. Tests run with the existing `@playwright/test`. `adb` is taken from the Android SDK platform-tools.
