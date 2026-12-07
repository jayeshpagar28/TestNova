import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'mobilewright';
import { loadEnv } from './src/utils/load-env.js';

// Before anything reads process.env: the test logins come from this workspace's .env.
loadEnv();

/**
 * Native Android tests (Enterprise): Mobilewright on a physical Android phone connected to this PC.
 *
 * The app is the newest APK uploaded on the Setup screen (apps/android/apps.json); TestNova installs
 * it on the phone before a run, so a run never installs, uninstalls or clears anything itself. The
 * phone is the one TestNova picked for the run (TESTNOVA_ANDROID_DEVICE); run by hand, any connected
 * physical Android phone is used.
 */
function newestPackage(): string | undefined {
  const index = join(import.meta.dirname, 'apps', 'android', 'apps.json');
  try {
    return existsSync(index) ? (JSON.parse(readFileSync(index, 'utf8')) as { packageName?: string }[])[0]?.packageName : undefined;
  } catch {
    return undefined;
  }
}

// TESTNOVA_EVIDENCE_MODE=on keeps the screen recording of every test (the dashboard sets it for
// single-test runs); otherwise only failed tests keep theirs. TESTNOVA_VIDEO=off: no recording.
const video = process.env.TESTNOVA_VIDEO === 'off' ? 'off' : process.env.TESTNOVA_EVIDENCE_MODE === 'on' ? 'on' : 'retain-on-failure';

export default defineConfig({
  platform: 'android',
  bundleId: process.env.TESTNOVA_ANDROID_PACKAGE ?? newestPackage(),
  deviceType: 'real',
  ...(process.env.TESTNOVA_ANDROID_DEVICE ? { deviceId: process.env.TESTNOVA_ANDROID_DEVICE } : {}),
  // the app is started fresh (closed, then launched) before every test; its data is kept
  autoAppLaunch: true,
  viewTree: 'on-failure',

  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  globalSetup: './src/android/global-setup.ts',
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],

  // one phone: one test at a time
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // one retry separates a transient hiccup (a slow launch, a toast over a button) from a real failure
  retries: 1,

  use: {
    actionTimeout: 15_000,
    appLaunchTimeout: 30_000,
    screenshot: 'only-on-failure',
    video,
  },

  projects: [{ name: 'android' }],
  outputDir: 'test-results',
} as Parameters<typeof defineConfig>[0]);
