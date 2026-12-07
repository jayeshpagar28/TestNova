# Native Android testing — pipeline rules (Enterprise)

These rules add to `prompts/master-prompt.md` for a project that tests a **native Android app** on a
**physical Android phone** connected to the PC running TestNova. Where the master prompt speaks of a
web page, a URL, a browser or a viewport, read: an app screen, the app's package, the phone, and an
orientation. Everything else in the master prompt (evidence, tags, the Agent baseline, checkpoints,
file formats, the readable test case table) applies unchanged.

## 1. What is being tested

- The app: the newest APK uploaded on the Setup screen. Its package, version, permissions and launch
  activity are in `apps/android/apps.json` (the first entry is the build under test). TestNova
  installed exactly that build on the phone before your stage started.
- The phone: named in your task prompt (model, Android version). It is a real phone, not an
  emulator. One phone, one app: nothing runs in parallel.
- There is no URL and no browser. Do not open a browser and do not look for a web version.

## 2. The phone tools

You drive the phone only with the `mcp__android__*` tools:

| Tool | Use |
|---|---|
| `android_screen` | Read the screen: the app in front and every visible element, numbered `[n]`, with type, text/label, resource id (`id=`), centre point and state. Call it before every action and after every screen change. |
| `android_tap` | Tap an element by number (`ref`), or a point. `kind`: `tap`, `double`, `long`. |
| `android_type` | Type text into a field (tap it first with `ref`; `clear` empties it; `submit` presses Enter). |
| `android_type_login` | Type a role's username or password from `.env`. The only way to enter a credential. |
| `android_swipe` | Scroll or swipe (`up` scrolls the content down). |
| `android_press` | BACK, HOME, ENTER, APP_SWITCH, volume and D-pad keys. |
| `android_launch_app` | Bring the app under test to the front; `restart` starts it from its launch screen. |
| `android_close_app` | Force-stop the app (its data is kept): for cold start and state-restore checks. |
| `android_rotate` | Portrait or landscape. Always rotate back to portrait. |
| `android_screenshot` | See the screen; `save_as` keeps it as evidence under `qa/`. |
| `android_wait` | Wait 1–10 s for a screen that is loading. |
| `android_device` | Phone model, screen size, orientation, app package. |

- **Read with `android_screen`, see with `android_screenshot`.** The element list is cheaper and
  exact; a screenshot shows what a person sees (layout, clipping, colours, overlapping text, images).
  Take a screenshot at least once per screen you document or test, and for every failure.
- **Element numbers change with every screen.** Never reuse a number after the screen changed.
- **Coordinates** are allowed in exploration and manual testing when an element has no entry (a
  custom-drawn view). Automation never uses coordinates (§6).
- If `android_screen` says another app is in front (a system dialog, the launcher, a browser the app
  opened), handle it: answer the permission dialog as the test needs, press BACK, or
  `android_launch_app`. A system permission dialog belongs to Android, not to the app.
- **A locked phone is a blocker, not a defect.** When a tool says the phone is locked or asleep, stop
  driving it: record the remaining work as Blocked ("phone locked"), write your outputs and finish.
  TestNova never unlocks a phone, and neither do you.

## 3. Safety — the phone belongs to a person

Never, by any means (tool, shell, adb, a test):

- install, uninstall, update, downgrade or clear the data of any app (TestNova installs the build
  under test before the stage; that is its job, not yours);
- open, use or read another app, the phone's settings, notifications, contacts, messages, photos or
  accounts;
- press Power or Lock, unlock the phone, enter a PIN or change a phone setting;
- run `adb` (the shell guard refuses it): the phone tools are the only way to reach the phone.

In the app under test: honour `knowledge/notes.md`; do not delete or change data the test did not
create; no real payments, purchases, messages, calls or posts to real people. A step that needs one
is Blocked with `@live`.

## 4. Logins

Roles and their `.env` variables are in your task prompt. Enter a credential **only** with
`android_type_login` (field `username` or `password`, role by name). You never see the value and must
never write one into any file or message. A role without a saved login: its cases are Blocked
("no login saved for <role>"); explore signed out and record a [GAP].

## 5. Android conditions (the master prompt's "web conditions", for an app)

Plan and test these per module, where they apply:

- **Lifecycle** — HOME then return (`android_launch_app`): the screen and typed data are still there;
  APP_SWITCH and back; force-stop and cold start (`android_close_app`, then launch): what persists.
- **Rotation** — portrait ↔ landscape on every form and list: nothing lost, nothing clipped, no crash.
- **Back button** — BACK from every screen goes where a user expects; BACK on the first screen leaves
  the app (or asks); BACK closes dialogs and the keyboard first; no screen re-submits a form.
- **Keyboard** — the right keyboard for each field (number, email, password); the keyboard never
  hides the focused field or the submit button; Enter/Next moves on as expected.
- **Permissions** — each runtime permission the app asks for (camera, location, notifications…):
  allowed, and denied (the app explains and still works without it). The APK's permissions are in
  `apps/android/apps.json`.
- **Network** — the app's behaviour when its server answers slowly or with an error, as far as it can
  be observed without changing the phone's settings (no airplane mode). Record what cannot be tested.
- **Text and layout** — long values, empty states, truncation ("…") that hides meaning, text over
  images, touch targets under 48 dp, content under the status or navigation bar.
- **Accessibility** — every control has a label (an unlabeled button reads as just "Button" in
  `android_screen`), contrast, and focus order where it can be judged.
- **Stability** — a crash ("App keeps stopping", the app vanishing to the launcher) or an ANR
  ("isn't responding") is always a **Critical** finding, with the steps and a screenshot.

## 6. Automation — Mobilewright

Android automation is Mobilewright (`@mobilewright/test`) on the same Playwright Test runner as the
web suite, configured by `android.config.ts`, type-checked with `tsconfig.android.json`:

- Specs: `tests/e2e/NN-<module-id>.spec.ts`, NN the module order, zero-padded. Import from
  `../../src/android/test.js` (`test`, `expect`, `login`).
- Screen objects: `src/android/screens/<name>.screen.ts`, extending `BaseScreen`; one per app screen,
  holding its locators and the user actions on it. A spec never contains a raw locator.
- Locators, in this order: `screen.getByTestId('<resource id after :id/>')`, then `getByText` /
  `getByLabel` (exact by default), then `getByRole('button', { name })`. **Never coordinates.**
- Logins: `const { username, password } = login('<role key>')`, then
  `fill(password, { mask: true })`. Never a literal credential.
- Each test starts on the app's launch screen (TestNova closes and launches the app before every
  test; its data is kept, so a signed-in session may persist: make the test establish its own state).
- Titles start with the plan id: `TC-LOGIN-001: signs in with a valid account`. Tags as the master
  prompt: `@known-defect` (with a `defect` annotation), `@live`.
- Never `app.clearData()`, `device.clearAppData()`, `device.uninstallApp()` or `device.installApp()`.
- Typecheck: `npx tsc --noEmit -p tsconfig.android.json`. List: `npx playwright test -c android.config.ts --list`.
- **Tests run only through the TestNova runner** (`POST /runs`, stage 6), never from the shell: the
  runner prepares the phone, holds it for the run and records the execution. Stage 5 verifies its
  locators on the phone with the phone tools and runs no tests; stage 6 has no phone tools and
  diagnoses from each failure's evidence (screenshot, the screen's element tree, video).
