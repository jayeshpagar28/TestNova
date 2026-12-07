/**
 * A project's run settings, for the server: the JavaScript twin of src/utils/project.ts (the server
 * runs plain Node and cannot import TypeScript). Read from projects/<id>/project.json only: with
 * several projects, a global APP_URL / TEST_BROWSERS override would apply to all of them, so the
 * server ignores those (a one-off run from a terminal still honours them in the workspace).
 * Credentials are never read here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { activeProjectId, androidOnly, isProjectId, workspaceDir } from './workspace.mjs';
import { typeKeys } from './testing-types.mjs';
import { evidenceOf, planOf } from './plan.mjs';

const BROWSERS = ['chromium', 'firefox', 'webkit'];

const readJson = (path) => {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  } catch {
    return null;
  }
};

/**
 * The project's URL, environment and browsers; null when it does not exist or has no URL. An
 * Enterprise project that tests native Android only has no URL: it runs on a phone (`android`).
 */
export function projectConfig(pid) {
  if (!isProjectId(pid)) return null;
  const file = readJson(join(workspaceDir(pid), 'project.json'));
  const android = androidOnly(workspaceDir(pid));
  if (!file?.url && !android) return null;
  const browsers = (file.browsers ?? []).filter((b) => BROWSERS.includes(b));
  return {
    id: pid,
    name: file.name ?? pid,
    url: file.url ?? '',
    android,
    environment: file.environment ?? 'QA',
    browsers: browsers.length ? browsers : ['chromium'],
    testingTypes: typeKeys(file.testingTypes ?? file.testingType),
    plan: planOf(file.plan),
    evidence: evidenceOf(file.evidence),
  };
}

/** The default project's settings (projects/active.json). */
export const activeProject = () => projectConfig(activeProjectId());
