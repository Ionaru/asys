// SPDX-License-Identifier: EUPL-1.2

import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures.ts';

export const doneOnTopPick = (page: Page): Locator =>
  page.locator('article.asys-top-pick').getByRole('button', { name: 'Done', exact: true });

/** Lets the 5 s Undo window end on the fake clock, and returns the command that carried what was held once it is answered. */
export const endUndoWindow = async (page: Page): Promise<Record<string, unknown>> => {
  // The Undo bar rises where the pointer just clicked, and a pointer inside it pauses the window.
  await page.mouse.move(0, 0);
  const sent = page.waitForResponse('**/v1/commands');
  await page.clock.fastForward(5_000);
  const response = await sent;
  expect(response.status()).toBe(200);
  return response.request().postDataJSON() as Record<string, unknown>;
};
