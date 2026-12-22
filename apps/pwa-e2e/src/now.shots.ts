// SPDX-License-Identifier: EUPL-1.2

// Screenshots of Now. Run: pnpm exec nx run pwa-e2e:shots -- src/now.shots.ts
import type { Page } from '@playwright/test';
import { DESKTOP, PHONE, expect, pinClock, shoot, test } from './support/screenshots.ts';
import { captureTask, Importance, seedTask } from './support/seed.ts';
import { addDays, zonedDate } from './support/time.ts';

// A Tuesday at 10:00, so every run shows the same dates.
const AT = zonedDate('2026-10-27', '10:00');

const seed = async (page: Page): Promise<void> => {
  const today = await pinClock(page, AT);
  await seedTask(page, {
    title: 'Plan the year',
    importance: Importance.High,
    estimateMinutes: 60,
  });
  await seedTask(page, {
    title: 'Sort the holiday photos',
    importance: Importance.Low,
    estimateMinutes: 45,
  });
  await seedTask(page, {
    title: 'Water the plants',
    importance: Importance.Low,
    estimateMinutes: 5,
    due: { date: addDays(today, 1), time: '09:00' },
  });
  await seedTask(page, {
    title: 'Send the report',
    importance: Importance.Normal,
    estimateMinutes: 45,
    due: { date: today, time: '16:00' },
  });
  await seedTask(page, {
    title: 'Renew the permit',
    importance: Importance.Normal,
    estimateMinutes: 15,
    due: { date: addDays(today, -1), time: '17:00' },
  });
  await captureTask(page, { title: 'Call the plumber' });
  await page.goto('/now');
  await expect(page.locator('article.asys-top-pick .asys-top-pick__title')).toHaveText(
    'Renew the permit',
  );
  await expect(page.locator('a.asys-task-row .asys-task-row__title')).toHaveText([
    'Send the report',
    'Water the plants',
    'Plan the year',
    'Sort the holiday photos',
  ]);
};

test.describe('phone', () => {
  test.use(PHONE);

  test('Now', async ({ page }) => {
    await seed(page);
    await shoot(page, '01-now', 'Now', { group: 'Phone' });
  });
});

test.describe('desktop', () => {
  test.use(DESKTOP);

  test('Now, wide', async ({ page }) => {
    await seed(page);
    await shoot(page, '02-now-wide', 'Now', { group: 'Desktop' });
  });
});
