/**
 * The test API for Android specs: Mobilewright's `test` and `expect`, and this project's logins.
 *
 *   import { test, expect, login } from '../../src/android/test.js';
 *
 *   test('TC-LOGIN-001 signs in with valid credentials @smoke', async ({ screen }) => {
 *     const { username, password } = login();          // the default role, from .env
 *     await screen.getByTestId('email').fill(username);
 *     await screen.getByTestId('password').fill(password, { mask: true });
 *     ...
 *   });
 *
 * A test that needs a login skips (Blocked) when the login is not configured, rather than failing as
 * an app defect.
 */
import { test, expect } from '@mobilewright/test';
import { credentialsFor, envPrefix } from '../utils/project.js';

export { test, expect };

/** The username and password of a role (default role when omitted), from this workspace's .env. */
export function login(roleKey = ''): { username: string; password: string } {
  const c = credentialsFor(roleKey);
  test.skip(!c.username || !c.password, `Blocked: no login for this role. Set ${envPrefix(roleKey)}USERNAME and ${envPrefix(roleKey)}PASSWORD on the Setup screen.`);
  return { username: c.username, password: c.password };
}
