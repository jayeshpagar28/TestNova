import { randomUUID } from 'node:crypto';
import { loadEnv } from '../utils/load-env.js';
import { credentialsFor, envPrefix, ROOT } from '../utils/project.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Preflight of an Android run, before any test: the app to test is known, and the logins are
 * listed. TestNova itself checked the phone (connected, unlocked, the newest APK installed) before
 * starting the run; run by hand, Mobilewright finds the phone.
 */
type Role = { name: string; key: string };

export default async function globalSetup(): Promise<void> {
  const env = loadEnv(ROOT);
  const lines: string[] = [];
  const fail: string[] = [];
  lines.push(env.file ? `✓ .env loaded (${env.applied.length} set)` : '! No .env file: tests that need a login are Blocked.');

  const pkg = process.env.TESTNOVA_ANDROID_PACKAGE ?? (() => {
    try {
      return (JSON.parse(readFileSync(join(ROOT, 'apps', 'android', 'apps.json'), 'utf8')) as { packageName?: string }[])[0]?.packageName;
    } catch {
      return undefined;
    }
  })();
  if (pkg) lines.push(`✓ App ${pkg}`);
  else fail.push('No Android app: upload the APK on the Setup screen.');
  lines.push(process.env.TESTNOVA_ANDROID_DEVICE ? `✓ Phone ${process.env.TESTNOVA_ANDROID_DEVICE}` : '! No phone chosen: Mobilewright uses the first connected physical Android phone.');

  const project = existsSync(join(ROOT, 'project.json')) ? (JSON.parse(readFileSync(join(ROOT, 'project.json'), 'utf8')) as { roles?: Role[] }) : {};
  for (const role of project.roles ?? []) {
    const c = credentialsFor(role.key);
    if (!c.username || !c.password) lines.push(`! No login for role "${role.name}" (${envPrefix(role.key)}USERNAME / PASSWORD): its tests are Blocked.`);
  }
  // one id per run, shared by every worker
  process.env.TESTNOVA_RUN_ID ??= randomUUID();

  console.log(`\nTestNova Android preflight\n${[...lines, ...fail.map((f) => `✗ ${f}`)].map((l) => `  ${l}`).join('\n')}\n`);
  if (fail.length) throw new Error(`Preflight failed: ${fail.join(' ')}`);
}
