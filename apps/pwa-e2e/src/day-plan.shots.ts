// SPDX-License-Identifier: EUPL-1.2

// Screenshots of the Day plan. Run: pnpm exec nx run pwa-e2e:shots -- src/day-plan.shots.ts
import type { Page } from '@playwright/test';
import {
  DESKTOP,
  PHONE,
  blurActive,
  expect,
  pinClock,
  scrollTo,
  shoot,
  shootEnds,
  test,
} from './support/screenshots.ts';
import {
  addBlocker,
  areaId,
  captureTask,
  completeTask,
  Importance,
  seedTask,
  setDayPlan,
} from './support/seed.ts';
import { addDays, localToday, skipNearMidnight, zonedDate } from './support/time.ts';

// The mockup's Monday. Only for the screens before the day is started: the server ignores a Day plan of a past date.
const PICKING_AT = zonedDate('2026-12-21', '10:00');

const CASE = 'Client case for Bart';

const SURFACE = 'Surface for the plasterer';

const INTAKE = 'Intranet: intake talk';

const TRIMMER = 'Find a trimmer';

const PLASTERER = 'Find a plasterer';

const CHECKLIST = 'Cohabitation contract checklist';

const AGENTS = 'Intranet: agents';

interface Seeded {
  readonly case: string;
  readonly surface: string;
  readonly intake: string;
}

/** The mockup's seven Tasks in English, captured in the Picker's order. */
const seedMockup = async (page: Page): Promise<Seeded> => {
  const work = await areaId(page, 'Work');
  const personal = await areaId(page, 'Personal');
  const add = (
    title: string,
    area: string,
    importance: (typeof Importance)[keyof typeof Importance],
    estimateMinutes: number,
  ): Promise<string> => seedTask(page, { title, areaId: area, importance, estimateMinutes });
  const seeded = {
    case: await add(CASE, work, Importance.High, 15),
    surface: await add(SURFACE, personal, Importance.High, 15),
    intake: await add(INTAKE, work, Importance.Normal, 25),
  };
  await add(TRIMMER, personal, Importance.Normal, 15);
  const plasterer = await add(PLASTERER, personal, Importance.Normal, 60);
  await add(CHECKLIST, personal, Importance.Normal, 45);
  await add(AGENTS, work, Importance.Low, 45);
  await addBlocker(page, plasterer, seeded.surface);
  return seeded;
};

/** The mockup's Tasks with the first three as today's Day plan, on the server's date. */
const seedStarted = async (page: Page): Promise<Seeded> => {
  const seeded = await seedMockup(page);
  await setDayPlan(page, {
    date: localToday().date,
    minutes: 60,
    taskIds: [seeded.case, seeded.surface, seeded.intake],
  });
  return seeded;
};

/** Opens `path` at 10:00 on the server's date, with Work as the Current Area, for the Evergreen palette. */
const openToday = async (page: Page, path: string): Promise<void> => {
  const { date, isoWeekday } = localToday();
  await pinClock(page, zonedDate(date, '10:00'));
  await page.goto('/now');
  // At a weekend Work is outside its Active hours, so it is picked.
  if (isoWeekday > 5) {
    await page.getByRole('combobox', { name: 'Current Area' }).selectOption({ label: 'Work' });
    await expect(page.locator('html')).not.toHaveAttribute('data-palette');
  }
  await page.goto(path);
};

const openPicking = async (page: Page): Promise<void> => {
  await seedMockup(page);
  await pinClock(page, PICKING_AT);
  await page.goto('/today');
  await expect(
    page.getByRole('heading', { level: 1, name: "Pick today's Tasks", exact: true }),
  ).toBeVisible();
  await expect(page.locator('.today__date')).toHaveText('Mon 21 Dec');
  await expect(page.locator('ul.today__list--above .asys-plan-row__title')).toHaveText([
    CASE,
    SURFACE,
    INTAKE,
  ]);
  await expect(page.locator('.asys-plan-line')).toHaveText('55 min of 1 h');
  await expect(page.locator('.today__summary')).toHaveText(
    '3 Tasks · 55 min · Personal 15 min, Work 40 min',
  );
};

const topTitle = (page: Page) => page.locator('.asys-top-pick__title');

test.describe('phone', () => {
  test.use(PHONE);

  test('picking the Tasks', async ({ page }) => {
    await openPicking(page);
    await shoot(page, '01-picking', 'Picking', { group: 'Picking' });

    await scrollTo(page, 'end');
    await expect(page.getByRole('button', { name: 'Start the day', exact: true })).toBeInViewport();
    await shoot(page, '03-picking-end', 'Start the day and the summary', { group: 'Picking' });

    await page.getByRole('button', { name: `Add to today: ${TRIMMER}`, exact: true }).tap();
    const line = page.locator('.asys-plan-line');
    await expect(line).toHaveText('1 h 10 of 1 h, 10 min over');
    await line.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await blurActive(page);
    await shoot(page, '02-over', 'Over the time', { group: 'Picking' });
  });

  test('the started day', async ({ page }) => {
    skipNearMidnight(test);
    const seeded = await seedStarted(page);
    await completeTask(page, seeded.case);
    await openToday(page, '/today');
    await expect(
      page.getByRole('heading', { level: 1, name: "Today's Tasks", exact: true }),
    ).toBeVisible();
    await expect(page.locator('.asys-plan-row__title--done')).toContainText(CASE);
    await shoot(page, '04-started', 'Started, one Done', { group: 'The day' });
  });

  test('Now with the plan', async ({ page }) => {
    skipNearMidnight(test);
    await seedTask(page, {
      title: 'Renew the permit',
      importance: Importance.Normal,
      estimateMinutes: 15,
      due: { date: addDays(localToday().date, -1) },
    });
    await seedStarted(page);
    await openToday(page, '/now');
    await expect(topTitle(page)).toHaveText(CASE);
    const section = page.getByRole('region', { name: "Not in today's plan" });
    const header = section.getByRole('button', { name: /Not in today's plan/ });
    await expect(header).toContainText('1 Overdue');
    await header.tap();
    await expect(section.locator('a.asys-task-row').first()).toBeVisible();
    await blurActive(page);
    await shootEnds(page, '05-now', 'Now with a Day plan', { group: 'The day' });
  });

  test('one Area Done', async ({ page }) => {
    skipNearMidnight(test);
    const seeded = await seedStarted(page);
    await completeTask(page, seeded.case);
    await openToday(page, '/now');
    await expect(topTitle(page)).toHaveText(INTAKE);
    await page
      .locator('article.asys-top-pick')
      .getByRole('button', { name: 'Done', exact: true })
      .tap();
    // A pointer inside the Undo bar holds its window, so the finish stays for both images.
    await page.locator('.asys-undo').hover();
    await expect(
      page.locator('asys-day-finish').getByRole('heading', { name: 'Work is done for today' }),
    ).toBeVisible();
    await blurActive(page);
    await shoot(page, '06-area-done', "Work's part is Done", { group: 'Finishing' });
  });

  test('the day Done', async ({ page }) => {
    skipNearMidnight(test);
    const seeded = await seedStarted(page);
    for (const taskId of [seeded.case, seeded.surface, seeded.intake]) {
      await completeTask(page, taskId);
    }
    await openToday(page, '/now');
    const finish = page.locator('asys-day-finish');
    await expect(finish.getByRole('heading', { name: 'Today is done' })).toBeVisible();
    await expect(finish.getByText('3 Tasks, 55 min', { exact: true })).toBeVisible();
    await shoot(page, '07-day-done', 'Today is done', { group: 'Finishing' });
  });

  test('Add to today on the Triage card', async ({ page }) => {
    skipNearMidnight(test);
    await seedStarted(page);
    await captureTask(page, { title: 'Book the boiler service' });
    await openToday(page, '/inbox');
    const card = page.getByRole('region', { name: 'Task to triage' });
    await expect(card.getByRole('textbox', { name: 'Title' })).toHaveValue(
      'Book the boiler service',
    );
    await card.getByRole('button', { name: 'Normal', exact: true }).tap();
    await card.getByRole('button', { name: '15 min', exact: true }).tap();
    const tick = card.getByRole('checkbox', { name: 'Add to today' });
    await tick.tap();
    await expect(tick).toBeChecked();
    await expect(card.locator('.asys-triage__today-total')).toHaveText(
      '1 h 10 of 1 h, 10 min over',
    );
    await blurActive(page);
    await shootEnds(page, '08-triage', 'Add to today', { group: 'Triage' });
  });
});

test.describe('desktop', () => {
  test.use(DESKTOP);

  test('picking the Tasks, wide', async ({ page }) => {
    await openPicking(page);
    await shoot(page, '09-picking-wide', 'Picking', { group: 'Desktop' });
  });
});
