/**
 * Enterprise: physical Android devices, through Mobilewright.
 *
 * A device check installs the project's newest APK on a connected phone, launches it, confirms it
 * reached the foreground, and keeps a screenshot and a screen recording as evidence. It is the
 * proof that the device, the app and the connection work before any Android test runs.
 *
 * Devices are the ones plugged into the PC hosting TestNova (USB debugging on). Mobilewright talks
 * to them through a mobilecli server it starts on 127.0.0.1 for the length of a check and stops
 * afterwards; that server refuses connections from web pages. Nothing here opens an ADB port.
 *
 * TestNova never uninstalls an app or clears its data: when an install needs that (another
 * signature, a downgrade), the check fails and says what to do on the phone.
 *
 * Records: projects/<id>/data/android-checks/<check id>/check.json, screenshot.png, recording.mp4.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { connectDevice } from 'mobilewright';
import { resolveMobilecliBinary } from '@mobilewright/driver-mobilecli';
import { PROJECTS, isProjectId } from './workspace.mjs';
import { listApks, requireEnterprise } from './enterprise.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Mobilewright's command line reports usage to its makers unless told not to. TestNova never shares
// anything about a project: off for this server and every process it starts (test runs inherit it).
process.env.MOBILEWRIGHT_DISABLE_TELEMETRY = '1';
process.env.DO_NOT_TRACK = '1';

// ── devices ─────────────────────────────────────────────────────────────────
/**
 * `mobilecli devices`, without blocking the server: Mobilewright's own listing waits synchronously,
 * which froze every other request while it ran. mobilecli may leave its background daemon running,
 * so the answer is read when the command exits, not when every inherited pipe closes.
 */
function mobilecliDevices() {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const child = spawn(resolveMobilecliBinary(), ['devices'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('the device list did not answer within 20 seconds'));
    }, 20_000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      // let the last output arrive
      setTimeout(() => {
        try {
          const devices = JSON.parse(out).data?.devices;
          if (!Array.isArray(devices)) throw new Error('no device list');
          resolve(devices);
        } catch {
          reject(new Error((err || out).trim().split('\n')[0] || `mobilecli exited with code ${code}`));
        }
      }, 50);
    });
  });
}

/** adb of the Android SDK (mobilecli finds it the same way), else the one on PATH. */
function adbPath() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  for (const root of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk')].filter(Boolean)) {
    if (existsSync(join(root, 'platform-tools', exe))) return join(root, 'platform-tools', exe);
  }
  return 'adb';
}
export function adb(serial, args, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let out = '';
    const child = spawn(adbPath(), ['-s', serial, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: timeoutMs });
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`adb ${args.join(' ')} exited with code ${code}`))));
  });
}

/**
 * Is the screen on and the phone unlocked? With the lock screen up, an app can still count as in
 * the foreground while the screenshot and recording are black, so a check would pass on no evidence.
 * The screen is woken (harmless); the lock is never touched: no PIN is entered, nothing is bypassed.
 */
export async function screenReady(serial) {
  const state = async () => {
    const [power, window] = await Promise.all([adb(serial, ['shell', 'dumpsys', 'power']), adb(serial, ['shell', 'dumpsys', 'window'])]);
    return { awake: /mWakefulness=Awake/.test(power), locked: /isKeyguardShowing=true|mKeyguardShowing=true/.test(window) };
  };
  let s = await state();
  if (!s.awake) {
    await adb(serial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
    await pause(1500);
    s = await state();
  }
  return s;
}

// one listing at a time, reused briefly: the page asks often
let listing = null;
let listed = { at: 0, devices: null };

/** Connected Android devices. Only a physical device that is online can be used. */
export async function listDevices() {
  if (listed.devices && Date.now() - listed.at < 2000) return listed.devices;
  listing ??= mobilecliDevices().finally(() => { listing = null; });
  let found;
  try {
    found = (await listing).filter((d) => d.platform === 'android');
  } catch (e) {
    throw fail(`Android devices cannot be listed on this PC: ${e.message.split('\n')[0]}. Check that the Android SDK platform-tools are installed.`, 503);
  }
  const devices = found.map((d) => {
    const reason = d.type !== 'real' ? 'Emulators are not supported: connect a physical Android device.'
      : d.state !== 'online' ? `The device is ${d.state}. Unlock it and accept the USB debugging prompt.`
        : null;
    return { id: d.id ?? '', name: d.name, model: d.model ?? null, androidVersion: d.version ?? null, type: d.type, state: d.state, usable: !reason, reason };
  });
  listed = { at: Date.now(), devices };
  return devices;
}

// ── checks ──────────────────────────────────────────────────────────────────
const checksDir = (pid) => join(PROJECTS, pid, 'data', 'android-checks');
const checkDir = (pid, id) => join(checksDir(pid), id);
const CHECK_ID = /^AC-\d{8}-\d{6}(-\d+)?$/;
const EVIDENCE = { 'screenshot.png': 'image/png', 'recording.mp4': 'video/mp4' };

/**
 * A device runs one check at a time, for one project, across every TestNova process on this PC: a
 * lock file per device names the process holding it. A lock whose process has ended is taken over.
 */
const locksDir = () => join(PROJECTS, '.device-locks');
const lockFile = (deviceId) => join(locksDir(), `${String(deviceId).replace(/[^\w.-]+/g, '_')}.json`);
const alive = (processId) => {
  try {
    process.kill(processId, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
/** Take the device, or name who holds it. */
export function lockDevice(deviceId, pid) {
  mkdirSync(locksDir(), { recursive: true });
  const file = lockFile(deviceId);
  const mine = JSON.stringify({ processId: process.pid, project: pid, at: Date.now() });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, mine, { flag: 'wx' });
      return null;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let holder = null;
    try {
      holder = JSON.parse(readFileSync(file, 'utf8'));
    } catch {}
    if (holder && alive(holder.processId)) return holder;
    rmSync(file, { force: true }); // left by a process that has ended
  }
  return { project: null };
}
export function unlockDevice(deviceId) {
  try {
    if (JSON.parse(readFileSync(lockFile(deviceId), 'utf8')).processId === process.pid) rmSync(lockFile(deviceId), { force: true });
  } catch {}
}

const save = (pid, record) => writeFileSync(join(checkDir(pid, record.id), 'check.json'), JSON.stringify(record, null, 1));

/** Newest first. */
export function listChecks(pid, limit = 20) {
  if (!isProjectId(pid) || !existsSync(checksDir(pid))) return [];
  return readdirSync(checksDir(pid)).filter((d) => CHECK_ID.test(d)).flatMap((d) => {
    try {
      const c = JSON.parse(readFileSync(join(checkDir(pid, d), 'check.json'), 'utf8'));
      // a record cut short (a crash mid-write) still reads as a whole one
      return [{ status: 'failed', startedAt: 0, endedAt: null, install: false, error: null, advice: null, ...c, id: d, app: { packageName: 'Unknown app', ...c.app }, device: { name: 'Unknown device', ...c.device }, steps: Array.isArray(c.steps) ? c.steps : [], evidence: Array.isArray(c.evidence) ? c.evidence : [] }];
    } catch {
      return [];
    }
  }).sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
}

/** An evidence file of a check, or null. */
export function checkEvidence(pid, id, file) {
  if (!isProjectId(pid) || !CHECK_ID.test(String(id)) || !EVIDENCE[file]) return null;
  const path = join(checkDir(pid, id), file);
  return existsSync(path) && statSync(path).isFile() ? { path, type: EVIDENCE[file] } : null;
}

function newCheckId(pid) {
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const base = `AC-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  let id = base;
  for (let n = 2; existsSync(checkDir(pid, id)); n += 1) id = `${base}-${n}`;
  return id;
}

/** What an install failure means, in words a tester can act on. */
export function installAdvice(message) {
  const m = String(message);
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(m)) return 'A build of this app signed with a different key is already on the phone. TestNova does not uninstall apps: remove it from the phone yourself (its data is lost), then run the check again.';
  if (/INSTALL_FAILED_VERSION_DOWNGRADE/i.test(m)) return 'A newer version of this app is already on the phone. TestNova does not downgrade apps: remove it from the phone yourself, or upload the newer APK.';
  if (/INSTALL_PARSE_FAILED_NO_CERTIFICATES|INSTALL_PARSE_FAILED_BAD_SIGNATURE|no certificates/i.test(m)) return 'The APK is not signed, so Android refuses it. Upload a signed build (a debug build is signed).';
  if (/INSTALL_FAILED_USER_RESTRICTED|USER_RESTRICTED/i.test(m)) return 'The phone refused the install. Allow installing over USB (on Xiaomi: Developer options → Install via USB; on Samsung, check the prompt on the phone), then run the check again.';
  if (/INSTALL_FAILED_NO_MATCHING_ABIS/i.test(m)) return 'The APK has no native code for this phone\'s processor. Upload a build that includes its CPU type.';
  if (/INSTALL_FAILED_OLDER_SDK/i.test(m)) return 'The phone\'s Android version is older than the app\'s minimum.';
  if (/INSTALL_FAILED_INSUFFICIENT_STORAGE/i.test(m)) return 'The phone does not have enough free storage.';
  return null;
}

/**
 * Start a check on a device for the project's newest APK; returns the record at once, and the check
 * carries on in the background (the record on disk is updated after every step).
 *
 * `install: false` launches the version already on the phone. `target` (tests only) launches another
 * installed app instead of the project's.
 */
export function startCheck(pid, project, { deviceId, install = true, target = null } = {}, devices, onChange = () => {}) {
  requireEnterprise(project);
  if (!project.platforms?.includes('android')) throw fail('Choose Native Android as a platform of this project first.', 409);
  const apk = listApks(pid)[0];
  if (!apk && !target) throw fail('Upload the Android app (APK) first.', 409);
  const apkPath = apk && join(PROJECTS, pid, 'apps', 'android', apk.file);
  if (install && !target && !existsSync(apkPath)) throw fail('The uploaded APK file is missing from this PC. Upload it again.', 409);
  const device = devices.find((d) => d.id === deviceId);
  if (!device) throw fail('That device is not connected. Plug it in with USB debugging on, then refresh.', 409);
  if (!device.usable) throw fail(device.reason, 409);

  const holder = lockDevice(deviceId, pid);
  if (holder) throw fail(`${device.name} is busy with another check${holder.project === pid ? ' of this project' : ''}. Wait for it to finish.`, 409);
  const packageName = target?.packageName ?? apk.packageName;
  let record;
  try {
    const id = newCheckId(pid);
    mkdirSync(checkDir(pid, id), { recursive: true });
    record = {
      id, status: 'running', startedAt: Date.now(), endedAt: null,
      device: { id: device.id, name: device.name, model: device.model, androidVersion: device.androidVersion },
      app: target ? { packageName, label: target.label ?? packageName } : { apkId: apk.id, packageName, label: apk.label, versionName: apk.versionName, versionCode: apk.versionCode },
      install: Boolean(install && !target),
      steps: [], evidence: [], error: null, advice: null,
    };
    save(pid, record);
  } catch (e) {
    unlockDevice(deviceId);
    throw e;
  }
  run(pid, record, { apkPath, activity: target?.activity ?? apk?.launchableActivity ?? undefined, onChange })
    .catch((e) => console.error('android check', e))
    .finally(() => unlockDevice(deviceId));
  return record;
}

async function run(pid, record, { apkPath, activity, onChange }) {
  const dir = checkDir(pid, record.id);
  const { packageName } = record.app;
  let device = null;
  let recording = false;
  let outcome = 'failed';
  const update = () => {
    save(pid, record);
    onChange(record);
  };
  /** One step: its time and outcome are recorded; a failure ends the check unless `soft`. */
  const step = async (name, fn, { soft = false } = {}) => {
    const entry = { name, status: 'running', ms: null, detail: null };
    record.steps.push(entry);
    update();
    const t = Date.now();
    try {
      entry.detail = (await fn()) ?? null;
      entry.status = 'passed';
      return true;
    } catch (e) {
      entry.status = soft ? 'warning' : 'failed';
      entry.detail = String(e.message ?? e).split('\n')[0].slice(0, 400);
      if (!soft) throw Object.assign(e, { step: name });
      return false;
    } finally {
      entry.ms = Date.now() - t;
      update();
    }
  };
  try {
    await step('Connect to device', async () => {
      // the type is known, so Mobilewright does not list devices again (synchronously)
      device = await connectDevice({ platform: 'android', deviceId: record.device.id, deviceType: 'real', installTimeout: 300_000, appLaunchTimeout: 30_000, timeout: 60_000 });
      const size = await device.screenSize();
      record.device.screen = `${size.width}×${size.height}`;
      return `${record.device.name} · Android ${record.device.androidVersion ?? '?'} · ${record.device.screen}`;
    });
    const installed = async () => (await device.listApps()).find((a) => a.bundleId === packageName) ?? null;
    if (record.install) {
      await step('Install app', async () => {
        const before = await installed();
        await device.installApp(apkPath);
        const after = await installed();
        if (!after) throw new Error('The install reported success, but the app is not on the phone.');
        const how = !before ? 'Installed' : before.version && before.version === after.version ? 'Reinstalled' : `Updated from ${before.version ?? 'an earlier version'}`;
        return `${how}; the phone reports version ${after.version ?? 'unknown'}`;
      });
    } else {
      await step('Find installed app', async () => {
        const app = await installed();
        if (!app) throw new Error(`${packageName} is not installed on this phone. Run the check with install on.`);
        return `Version ${app.version ?? 'unknown'} is installed`;
      });
    }
    await step('Screen on and unlocked', async () => {
      const s = await screenReady(record.device.id);
      if (!s.awake) throw Object.assign(new Error('The phone\'s screen did not turn on.'), { advice: 'Turn the screen on and unlock the phone, then run the check again. In Developer options, "Stay awake" keeps the screen on while the phone charges.' });
      if (s.locked) throw Object.assign(new Error('The phone is locked.'), { advice: 'Unlock the phone, then run the check again. TestNova never enters a PIN or bypasses the lock. In Developer options, "Stay awake" keeps the screen on while the phone charges, so it does not lock during a run.' });
      return 'The screen is on and the phone is unlocked';
    });
    await step('Start screen recording', async () => {
      await device.startRecording({ output: join(dir, 'recording.mp4'), timeLimit: 60 });
      recording = true;
    }, { soft: true });
    await step('Launch app', async () => {
      await device.launchApp(packageName, activity ? { activity } : undefined);
    });
    await step('App in foreground', async () => {
      // the first screen settles (splash, permission prompt) before it is judged
      await pause(3000);
      const front = await device.getForegroundApp();
      // On a first launch the app often asks for a permission. Android shows that dialog from its
      // own permission app, so that app is in front while ours is open underneath. It counts as
      // open when the dialog names this app; the check never answers the dialog (the AI stages
      // test permissions), so the screenshot shows it.
      if (front?.bundleId !== packageName && /permissioncontroller$/i.test(front?.bundleId ?? '')) {
        const asks = await permissionPrompt(device, record.app.label ?? packageName);
        if (asks) return `${record.app.label ?? packageName} is open and Android is asking for a permission: "${asks}" The check leaves it unanswered.`;
      }
      if (front?.bundleId !== packageName) throw new Error(`The app did not stay open: ${front?.name ?? front?.bundleId ?? 'another app'} is in the foreground.`);
      return `${front.name ?? packageName} is open`;
    });
    await step('Screenshot', async () => {
      writeFileSync(join(dir, 'screenshot.png'), await device.screen.screenshot());
      record.evidence.push('screenshot.png');
    });
    outcome = 'passed';
  } catch (e) {
    outcome = 'failed';
    record.error = `${e.step ?? 'Check'}: ${String(e.message ?? e).split('\n')[0].slice(0, 400)}`;
    record.advice = e.advice ?? installAdvice(e.message);
    // the screen at the moment of failure, when the device is still reachable; never the lock
    // screen (it can show the owner's notifications)
    const unlocked = record.steps.some((s) => s.name === 'Screen on and unlocked' && s.status === 'passed');
    if (device && unlocked && !record.evidence.includes('screenshot.png')) {
      try {
        writeFileSync(join(dir, 'screenshot.png'), await device.screen.screenshot());
        record.evidence.push('screenshot.png');
      } catch {}
    }
  } finally {
    if (recording) {
      await step('Save screen recording', async () => {
        await device.stopRecording();
        for (let i = 0; i < 20 && !existsSync(join(dir, 'recording.mp4')); i += 1) await pause(500);
        if (!existsSync(join(dir, 'recording.mp4'))) throw new Error('The recording was not saved.');
        record.evidence.push('recording.mp4');
      }, { soft: true }).catch(() => {});
    }
    // the app is closed, never uninstalled
    if (device && record.steps.some((s) => s.name === 'Launch app' && s.status === 'passed')) {
      await step('Close app', () => device.terminateApp(packageName), { soft: true }).catch(() => {});
    }
    if (device) await device.close().catch(() => {});
    // only now, after the recording is saved and the app closed: the page follows a check while
    // it is running and stops at its outcome, so an earlier outcome left those steps spinning
    record.status = outcome;
    record.endedAt = Date.now();
    update();
  }
}

// ── a phone ready for a stage or a run ─────────────────────────────────────
/** The versionCode of a package installed on the phone, or null when it is not installed. */
async function installedVersion(serial, packageName) {
  const out = await adb(serial, ['shell', 'dumpsys', 'package', packageName], 30_000).catch(() => '');
  return out.match(/versionCode=(\d+)/)?.[1] ?? null;
}

/**
 * The text of Android's permission dialog when it names the app (e.g. "Allow MapMyMaintenance to
 * take pictures and record video?"), else null: the dialog is the app's own request.
 */
async function permissionPrompt(device, appLabel) {
  try {
    const texts = [];
    const walk = (nodes) => {
      for (const n of nodes ?? []) {
        for (const t of [n.text, n.label]) if (t) texts.push(String(t));
        walk(n.children);
      }
    };
    walk(await device.screen.viewTree());
    const label = String(appLabel).toLowerCase();
    return texts.find((t) => t.toLowerCase().includes(label) && /allow/i.test(t))?.slice(0, 200) ?? null;
  } catch {
    return null;
  }
}

/**
 * Make a phone ready for the project's newest APK, before an AI stage or a test run uses it: a
 * physical phone that is connected, awake and unlocked, with that exact build installed. A phone
 * with another version gets this one installed over it (`adb install -r`: the app's data is kept);
 * an install that would need an uninstall (another signature, a downgrade) fails with the advice.
 * Nothing is uninstalled or cleared. `deviceId`: a phone to prefer, when it is usable. `signal`:
 * stops the work (a Stop of the pipeline or the run), the install included.
 */
export async function prepareDevice(pid, { deviceId = null, signal = null } = {}) {
  const stopped = () => {
    if (signal?.aborted) throw Object.assign(fail('Stopped before the phone was ready.', 409), { code: 'STOPPED' });
  };
  const apk = listApks(pid)[0];
  if (!apk) throw fail('Upload the Android app (APK) on the Setup screen first.', 409);
  const apkPath = join(PROJECTS, pid, 'apps', 'android', apk.file);
  if (!existsSync(apkPath)) throw fail('The uploaded APK file is missing from this PC. Upload it again on the Setup screen.', 409);
  const devices = await listDevices();
  const usable = devices.filter((d) => d.usable);
  const device = usable.find((d) => d.id === deviceId) ?? usable[0];
  if (!device) {
    throw fail(devices.length
      ? `No usable Android phone: ${devices.map((d) => `${d.name}: ${d.reason}`).join('; ')}`
      : 'No Android phone is connected. Connect the phone by USB with USB debugging on, unlock it, and try again.', 409);
  }
  const screen = await screenReady(device.id);
  if (!screen.awake || screen.locked) {
    throw Object.assign(fail(`${device.name} is ${screen.locked ? 'locked' : 'asleep'}. Unlock it and try again. TestNova never enters a PIN; Developer options → "Stay awake" keeps the screen on while the phone charges.`, 409), { code: 'DEVICE_LOCKED' });
  }
  stopped();
  const before = await installedVersion(device.id, apk.packageName);
  let install = 'kept';
  if (before !== String(apk.versionCode)) {
    stopped();
    try {
      await new Promise((resolve, reject) => {
        let out = '';
        const child = spawn(adbPath(), ['-s', device.id, 'install', '-r', apkPath], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 300_000, ...(signal ? { signal } : {}) });
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        child.on('error', reject);
        child.on('exit', (code) => (code === 0 && /Success/.test(out) ? resolve() : reject(new Error(out.trim().split('\n').pop() || `adb install exited with code ${code}`))));
      });
    } catch (e) {
      stopped();
      // Android's reason (e.g. "Failure [INSTALL_FAILED_VERSION_DOWNGRADE: …]"), without this PC's file path
      const reason = String(e.message).split(apkPath).join('the APK').replace(/^adb(\.exe)?:\s*failed to install the APK:\s*/i, '').slice(0, 300);
      const advice = installAdvice(e.message);
      throw Object.assign(fail(`${apk.packageName} ${apk.versionName ?? apk.versionCode} (${apk.versionCode}) could not be installed on ${device.name}${before ? `, which has version code ${before}` : ''}: ${reason}${advice ? ` ${advice}` : ''}`, 409), { code: 'INSTALL_FAILED' });
    }
    install = before ? 'updated' : 'installed';
  }
  stopped();
  return { device, apk, install, previousVersion: before };
}

/** A check left "running" by a server that stopped mid-check. */
export function markInterrupted(pid) {
  for (const c of listChecks(pid, 1000)) {
    if (c.status !== 'running') continue;
    Object.assign(c, { status: 'failed', error: 'Interrupted: TestNova stopped during the check.', endedAt: c.endedAt ?? Date.now() });
    save(pid, c);
  }
}
