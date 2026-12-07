import type { Locator, Screen } from 'mobilewright';
import { expect } from '@mobilewright/test';

/**
 * The base of every screen object (src/android/screens/<name>.screen.ts): the Android counterpart
 * of a page object. A screen object holds the locators of one app screen and the actions a user
 * performs on it; specs call those actions and assert on what the user sees.
 *
 * Locators, in this order: getByTestId (the resource-id after ":id/"), getByText / getByLabel,
 * getByRole with a name. Never coordinates.
 */
export abstract class BaseScreen {
  constructor(protected readonly screen: Screen) {}

  /** An element that is visible only when this screen is shown. */
  protected abstract readonly marker: Locator;

  /** Wait until this screen is shown. */
  async expectShown(): Promise<void> {
    await expect(this.marker).toBeVisible();
  }

  /** The Android back button. */
  async back(): Promise<void> {
    await this.screen.goBack();
  }

  /** Close the on-screen keyboard if it is open. */
  async hideKeyboard(): Promise<void> {
    if (await this.screen.keyboard.isVisible()) await this.screen.keyboard.hide();
  }
}
