/**
 * The Enterprise plan: the platforms a project tests (web, native Android or both) and the Android
 * app (APK) it tests on a device.
 *
 * Only Enterprise projects have platforms; Default and Pro are web only and never read this file's
 * settings. The Android pipeline stages come later: until then an Enterprise project that includes
 * Android can store its app and settings, but its pipeline does not start.
 *
 * APKs are kept in projects/<id>/apps/android/ (never served back, never mirrored to Supabase):
 * every version uploaded stays, and apps.json lists them newest first.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECTS, isProjectId } from './workspace.mjs';

export const PLATFORMS = [
  { id: 'web', label: 'Web' },
  { id: 'android', label: 'Native Android' },
];
const IDS = PLATFORMS.map((p) => p.id);
/** Largest APK accepted. */
export const MAX_APK = 500 * 1024 * 1024;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/** The saved platforms. Only Enterprise has a choice; every other plan, and an unset one, is web. */
export function platformsOf(plan, raw) {
  if (plan !== 'enterprise') return ['web'];
  const list = IDS.filter((id) => Array.isArray(raw) && raw.includes(id));
  return list.length ? list : ['web'];
}

/** Platforms sent by the Setup form. */
export function parsePlatforms(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.some((p) => !IDS.includes(p))) throw fail('Choose Web, Native Android, or both.');
  return IDS.filter((id) => raw.includes(id));
}

export const platformsLabel = (list) => list.map((id) => PLATFORMS.find((p) => p.id === id)?.label ?? id).join(' + ');

/** Refuse what needs the Enterprise plan. */
export function requireEnterprise(project) {
  if (project?.plan !== 'enterprise') throw fail('Native Android testing belongs to the Enterprise plan.', 403);
}

// ── Android SDK tools ───────────────────────────────────────────────────────
/** The newest build-tools folder of the Android SDK, or null. */
function buildTools() {
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk')].filter(Boolean);
  for (const root of roots) {
    const dir = join(root, 'build-tools');
    if (!existsSync(dir)) continue;
    const versions = readdirSync(dir).filter((v) => existsSync(join(dir, v, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2')));
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (versions.length) return join(dir, versions[0]);
  }
  return null;
}
const javaBin = () => (process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java');

function exec(cmd, args, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, timeout: timeoutMs });
    } catch (e) {
      return resolve({ code: -1, out, err: e.message });
    }
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ code: -1, out, err: e.message }));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/** What `aapt2 dump badging` says about an APK. */
export function parseBadging(text) {
  const q = (re) => text.match(re)?.[1] ?? null;
  const all = (re) => [...text.matchAll(re)].map((m) => m[1]);
  const pkg = text.match(/^package: (.*)$/m)?.[1] ?? '';
  const attr = (name) => pkg.match(new RegExp(`\\b${name}='([^']*)'`))?.[1] ?? null;
  return {
    packageName: attr('name'),
    versionName: attr('versionName'),
    versionCode: attr('versionCode'),
    minSdk: q(/^(?:minSdkVersion|sdkVersion):'([^']*)'/m),
    targetSdk: q(/^targetSdkVersion:'([^']*)'/m),
    label: q(/^application-label:'([^']*)'/m),
    launchableActivity: q(/^launchable-activity: name='([^']*)'/m),
    abis: (q(/^native-code: (.*)$/m) ?? '').match(/'[^']*'/g)?.map((s) => s.slice(1, -1)) ?? [],
    permissions: all(/^uses-permission: name='([^']*)'/gm),
    debuggable: /^application-debuggable/m.test(text),
  };
}

// ── APK storage ─────────────────────────────────────────────────────────────
const appsDir = (pid) => join(PROJECTS, pid, 'apps', 'android');
const indexFile = (pid) => join(appsDir(pid), 'apps.json');

/** Uploaded APK versions, newest first. The first is the one tests use. */
export function listApks(pid) {
  if (!isProjectId(pid) || !existsSync(indexFile(pid))) return [];
  try {
    const list = JSON.parse(readFileSync(indexFile(pid), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Write the request body to disk, refusing more than MAX_APK. */
function receive(req, path) {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(path);
    const hash = createHash('sha256');
    let size = 0;
    let failed = null;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_APK) {
        failed = fail(`The APK is larger than ${MAX_APK / 1024 / 1024} MB.`, 413);
        req.unpipe(out);
        out.destroy();
        return;
      }
      hash.update(chunk);
    });
    req.on('error', (e) => { failed ??= e; });
    req.on('end', () => {
      if (failed) return reject(failed);
      out.end(() => resolve({ size, sha256: hash.digest('hex') }));
    });
    req.pipe(out);
  });
}

const fileName = (raw) => String(raw ?? '').replace(/[^\w.() -]+/g, '_').slice(0, 120) || 'app.apk';

/**
 * Store an uploaded APK after checking it: a ZIP archive that the SDK's aapt2 reads as an Android
 * package with a package name and version. The signature is checked with apksigner when Java is
 * available; an unsigned APK is kept, but a device will not install it.
 */
export async function saveApk(pid, req, { name } = {}) {
  const tools = buildTools();
  if (!tools) throw fail('The Android SDK build-tools (aapt2) were not found on this PC. Install them with Android Studio\'s SDK Manager, or set ANDROID_HOME.', 503);
  mkdirSync(appsDir(pid), { recursive: true });
  const temp = join(appsDir(pid), `.upload-${randomBytes(6).toString('hex')}.tmp`);
  try {
    const { size, sha256 } = await receive(req, temp);
    if (!size) throw fail('The file is empty.');
    const head = Buffer.alloc(4);
    const fd = openSync(temp, 'r');
    readSync(fd, head, 0, 4, 0);
    closeSync(fd);
    if (head.toString('hex') !== '504b0304') throw fail('This is not an APK: it is not a ZIP archive.');
    const badging = await exec(join(tools, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'), ['dump', 'badging', temp]);
    const meta = parseBadging(badging.out);
    if (badging.code !== 0 || !meta.packageName || !meta.versionCode) {
      // the SDK's first message, without this PC's file path
      const reason = (badging.err || badging.out).split(temp).join('the file').split('\n').find((l) => l.trim())?.trim().slice(0, 200);
      throw fail(`This is not an Android app the SDK can read${reason ? ` (${reason})` : ''}. Upload the .apk file (an .aab bundle cannot be installed directly).`);
    }
    const signer = join(tools, 'lib', 'apksigner.jar');
    let signature = { checked: false, valid: null, detail: 'apksigner not found' };
    if (existsSync(signer)) {
      const v = await exec(javaBin(), ['-jar', signer, 'verify', '--print-certs', temp]);
      if (v.code === -1) signature = { checked: false, valid: null, detail: 'Java was not found, so the signature was not checked.' };
      else {
        const digest = v.out.match(/certificate SHA-256 digest: ([0-9a-f]+)/i)?.[1] ?? null;
        signature = { checked: true, valid: v.code === 0, certificateSha256: digest, ...(v.code === 0 ? {} : { detail: 'Not signed, or the signature does not verify. A device will refuse to install it.' }) };
      }
    }
    const list = listApks(pid);
    const same = list.find((a) => a.sha256 === sha256);
    if (same) throw fail(`This APK is already uploaded (${same.packageName} ${same.versionName ?? same.versionCode}).`, 409);
    const id = `${meta.packageName}-${meta.versionCode}-${sha256.slice(0, 8)}`.replace(/[^\w.-]+/g, '_');
    const file = `${id}.apk`;
    renameSync(temp, join(appsDir(pid), file));
    const entry = { id, file, originalName: fileName(name), size, sha256, uploadedAt: new Date().toISOString(), ...meta, signature };
    writeFileSync(indexFile(pid), `${JSON.stringify([entry, ...list], null, 2)}\n`);
    return { apk: entry, apks: [entry, ...list] };
  } finally {
    if (existsSync(temp)) rmSync(temp, { force: true });
  }
}

