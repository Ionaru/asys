// SPDX-License-Identifier: EUPL-1.2

// The Day plan: picking on Today, Now following the plan and its finish, and Add to today at Triage. The clock is
// real, because the server only takes a Day plan for its own today, and the Tasks have no Area unless a test is
// about one, so nothing here depends on which Area is current.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/fixtures.ts';
import { doneOnTopPick, endUndoWindow } from './support/now.ts';
import {
  addBlocker,
  areaId,
  captureTask,
  completeTask,
  editTask,
  Importance,
  seedTask,
  setDayPlan,
  snapshot,
} from './support/seed.ts';
import type { ImportanceName } from './support/seed.ts';
import { addDays, localToday, skipNearMidnight } from './support/time.ts';
import { touchscreen } from './support/touch.ts';
import type { Point } from './support/touch.ts';

declare global {
  interface Window {
    __finishAnimations?: number;
  }
}

const INVOICE = 'Answer the invoice';

const WALL = 'Measure the wall';

const NOTES = 'Write the intake notes';

const TRIMMER = 'Call the trimmer';

const ARCHIVE = 'Sort the archive';

// Capture order is the Picker's order here: no Due, so Importance and then age decide.
const FIVE: readonly (readonly [string, ImportanceName, number])[] = [
  [INVOICE, Importance.High, 15],
  [WALL, Importance.High, 15],
  [NOTES, Importance.Normal, 25],
  [TRIMMER, Importance.Normal, 15],
  [ARCHIVE, Importance.Normal, 60],
];

const seedFive = async (page: Page): Promise<string[]> => {
  const ids: string[] = [];
  for (const [title, importance, estimateMinutes] of FIVE) {
    ids.push(await seedTask(page, { title, importance, estimateMinutes }));
  }
  return ids;
};

const storedPlan = async (page: Page): Promise<unknown> =>
  (await snapshot(page)).settings['dayPlan'];

const plan = (date: string, minutes: number, taskIds: readonly string[]) => ({
  date,
  minutes,
  items: taskIds.map((taskId) => ({ taskId, loggedMinutes: 0 })),
});

const heading = (page: Page, name: string): Locator =>
  page.getByRole('heading', { level: 1, name, exact: true });

const aboveTitles = (page: Page): Locator =>
  page.locator('ul.today__list--above .asys-plan-row__title');

const belowTitles = (page: Page): Locator =>
  page.locator('ul.today__list--below .asys-plan-row__title');

const item = (page: Page, title: string): Locator =>
  page
    .locator('li.today__item')
    .filter({ has: page.locator('.asys-plan-row__title', { hasText: title }) });

const line = (page: Page): Locator => page.locator('.asys-plan-line');

const grip = (page: Page, title: string): Locator =>
  page.getByRole('button', { name: `Move ${title}`, exact: true });

const addButton = (page: Page, title: string): Locator =>
  page.getByRole('button', { name: `Add to today: ${title}`, exact: true });

const takeOffButton = (page: Page, title: string): Locator =>
  page.getByRole('button', { name: `Take off today: ${title}`, exact: true });

const startButton = (page: Page): Locator =>
  page.getByRole('button', { name: 'Start the day', exact: true });

const topTitle = (page: Page): Locator => page.locator('.asys-top-pick__title');

const rowTitles = (page: Page): Locator =>
  page.locator('a.asys-task-row:visible .asys-task-row__title');

const planLink = (page: Page, text: string): Locator =>
  page.getByRole('link', { name: text, exact: true });

const finish = (page: Page): Locator => page.locator('asys-day-finish');

const undoButton = (page: Page): Locator =>
  page.locator('.asys-undo').getByRole('button', { name: 'Undo' });

const openToday = async (page: Page): Promise<void> => {
  await page.goto('/today');
  await expect(heading(page, "Pick today's Tasks")).toBeVisible();
};

/** Opens Today with the five Tasks, where an hour holds the first three. */
const openFive = async (page: Page): Promise<string[]> => {
  const ids = await seedFive(page);
  await openToday(page);
  await expect(aboveTitles(page)).toHaveText([INVOICE, WALL, NOTES]);
  await expect(belowTitles(page)).toHaveText([TRIMMER, ARCHIVE]);
  await expect(line(page)).toHaveText('55 min of 1 h');
  return ids;
};

const centreOf = async (locator: Locator): Promise<Point> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('the target has no box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/**
 * Clicks with the mouse where the target is, once the browser's own hit test finds the target there. `click()` cannot:
 * Today and Now have inline hosts, which `elementsFromPoint` lists above their own block children though a pointer
 * reaches the child.
 */
const clickAtCentre = async (target: Locator): Promise<void> => {
  await expect(target).toBeEnabled();
  await target.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const reached = await target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
    );
  });
  expect(reached, 'nothing covers the target').toBe(true);
  const { x, y } = await centreOf(target);
  await target.page().mouse.click(x, y);
};

const scrollY = (page: Page): Promise<number> => page.evaluate(() => window.scrollY);

// Records the most animations the finish had at any change of the page, so one that has already ended still counts.
const watchFinishAnimations = (): void => {
  window.__finishAnimations = 0;
  const sample = (): void => {
    const count = document.getAnimations().filter((animation) => {
      const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
      return target !== null && target.closest('asys-day-finish') !== null;
    }).length;
    window.__finishAnimations = Math.max(window.__finishAnimations ?? 0, count);
  };
  new MutationObserver(sample).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
  });
  document.addEventListener('animationstart', sample, true);
};

const finishAnimations = (page: Page): Promise<number> =>
  page.evaluate(() => {
    if (window.__finishAnimations === undefined) throw new Error('nothing watches the finish');
    return window.__finishAnimations;
  });

const resetFinishAnimations = (page: Page): Promise<void> =>
  page.evaluate(() => {
    window.__finishAnimations = 0;
  });

/** A plan of two Tasks with the first already Done, on Now with a fake clock and the finish watched. */
const openLastPlanned = async (page: Page): Promise<void> => {
  const invoice = await seedTask(page, {
    title: INVOICE,
    importance: Importance.High,
    estimateMinutes: 15,
  });
  const notes = await seedTask(page, {
    title: NOTES,
    importance: Importance.Normal,
    estimateMinutes: 25,
  });
  await setDayPlan(page, { date: localToday().date, minutes: 60, taskIds: [invoice, notes] });
  await completeTask(page, invoice);
  await page.addInitScript(watchFinishAnimations);
  await page.clock.install();
  await page.reload();
  await expect(topTitle(page)).toHaveText(NOTES);
};

const expectDayFinish = async (page: Page): Promise<void> => {
  await expect(finish(page)).toHaveCount(1);
  await expect(finish(page).getByRole('heading', { name: 'Today is done' })).toBeVisible();
  await expect(finish(page).getByText('2 Tasks, 40 min', { exact: true })).toBeVisible();
};

test('E1: the picked Tasks are what Now shows once the day is started', async ({ page }) => {
  skipNearMidnight(test);
  const [invoice, wall, notes, trimmer] = await openFive(page);

  await addButton(page, TRIMMER).click();
  await expect(aboveTitles(page)).toHaveText([INVOICE, WALL, NOTES, TRIMMER]);
  await expect(belowTitles(page)).toHaveText([ARCHIVE]);
  await expect(line(page)).toHaveText('1 h 10 of 1 h, 10 min over');

  await clickAtCentre(startButton(page));
  await expect(page).toHaveURL(/\/now$/);
  await expect(topTitle(page)).toHaveText(INVOICE);
  await expect(rowTitles(page)).toHaveText([WALL, NOTES, TRIMMER]);

  const stored = plan(localToday().date, 60, [invoice, wall, notes, trimmer]);
  await expect.poll(() => storedPlan(page)).toEqual(stored);

  await page.reload();
  await expect(topTitle(page)).toHaveText(INVOICE);
  await expect(rowTitles(page)).toHaveText([WALL, NOTES, TRIMMER]);
  expect(await storedPlan(page)).toEqual(stored);
});

test.describe('dragging with a mouse', () => {
  test.use({ viewport: { width: 1280, height: 1100 } });

  const dragOnto = async (page: Page, title: string, target: Locator): Promise<void> => {
    const from = await centreOf(grip(page, title));
    const to = await centreOf(target);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y - 12, { steps: 3 });
    await page.mouse.move(from.x, to.y, { steps: 30 });
    await page.mouse.up();
  };

  test('E2: a grip drags a Task in from below the line and reorders above it', async ({ page }) => {
    skipNearMidnight(test);
    await openFive(page);
    const above = page.locator('ul.today__list--above > li');

    await dragOnto(page, TRIMMER, above.nth(1));
    await expect(aboveTitles(page)).toHaveText([INVOICE, TRIMMER, WALL, NOTES]);
    await expect(belowTitles(page)).toHaveText([ARCHIVE]);
    await expect(line(page)).toHaveText('1 h 10 of 1 h, 10 min over');

    await dragOnto(page, NOTES, above.nth(0));
    await expect(aboveTitles(page)).toHaveText([NOTES, INVOICE, TRIMMER, WALL]);
    await expect(belowTitles(page)).toHaveText([ARCHIVE]);
  });
});

test.describe('dragging by touch', () => {
  test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true });

  test('E2: a grip drags a Task from above the line to below it', async ({ page }) => {
    skipNearMidnight(test);
    await openFive(page);
    await line(page).evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const screen = await touchscreen(page);

    const from = await centreOf(grip(page, NOTES));
    const to = await centreOf(item(page, TRIMMER));
    await screen.drag(from, { x: from.x, y: to.y }, { steps: 20, holdMs: 150 });

    await expect(aboveTitles(page)).toHaveText([INVOICE, WALL]);
    await expect(belowTitles(page).filter({ hasText: NOTES })).toHaveCount(1);
    await expect(line(page)).toHaveText('30 min of 1 h');
  });

  test('E2: a touch on the grip drags and never scrolls, a touch on a title scrolls', async ({
    page,
  }) => {
    skipNearMidnight(test);
    await seedFive(page);
    // Enough rows below the line that the page is taller than the screen.
    for (let index = 1; index <= 8; index++) {
      await seedTask(page, {
        title: `Later Task ${index}`,
        importance: Importance.Low,
        estimateMinutes: 25,
      });
    }
    await openToday(page);
    await expect(aboveTitles(page)).toHaveText([INVOICE, WALL, NOTES]);
    await expect(belowTitles(page)).toHaveCount(10);
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
    ).toBeGreaterThan(300);
    expect(await scrollY(page)).toBe(0);
    const screen = await touchscreen(page);

    // The finger goes up, which would scroll the page down anywhere but on a grip.
    const from = await centreOf(grip(page, NOTES));
    const to = await centreOf(item(page, INVOICE));
    await screen.down(from);
    for (let step = 1; step <= 20; step++) {
      await screen.move({ x: from.x, y: from.y + ((to.y - from.y) * step) / 20 });
      await sleep(16);
    }
    expect(await scrollY(page), 'during the drag').toBe(0);
    await sleep(150);
    await screen.up();
    await expect(aboveTitles(page)).toHaveText([NOTES, INVOICE, WALL]);
    expect(await scrollY(page), 'after the drag').toBe(0);

    const title = await centreOf(item(page, WALL).locator('.asys-plan-row__title'));
    await screen.drag(title, { x: title.x, y: title.y - 250 });
    await expect.poll(() => scrollY(page)).toBeGreaterThan(0);
    await expect(aboveTitles(page)).toHaveText([NOTES, INVOICE, WALL]);
    await expect(page).toHaveURL(/\/today$/);
  });
});

test('E3: the arrow keys move a Task from its grip and say where it went', async ({ page }) => {
  skipNearMidnight(test);
  await openFive(page);
  const status = page.locator('.today__announcement');
  const handle = grip(page, WALL);
  await handle.focus();

  const press = async (
    key: 'ArrowUp' | 'ArrowDown',
    said: string,
    above: readonly string[],
    below: readonly string[],
  ): Promise<void> => {
    await page.keyboard.press(key);
    await expect(status).toHaveText(said);
    await expect(aboveTitles(page)).toHaveText([...above]);
    await expect(belowTitles(page)).toHaveText([...below]);
    await expect(handle).toBeFocused();
  };

  await press(
    'ArrowUp',
    `${WALL} is number 1 of 3 today.`,
    [WALL, INVOICE, NOTES],
    [TRIMMER, ARCHIVE],
  );
  await press(
    'ArrowDown',
    `${WALL} is number 2 of 3 today.`,
    [INVOICE, WALL, NOTES],
    [TRIMMER, ARCHIVE],
  );
  await press(
    'ArrowDown',
    `${WALL} is number 3 of 3 today.`,
    [INVOICE, NOTES, WALL],
    [TRIMMER, ARCHIVE],
  );
  await press('ArrowDown', `${WALL} is not in today.`, [INVOICE, NOTES], [WALL, TRIMMER, ARCHIVE]);
  await press('ArrowUp', `${WALL} is in today.`, [INVOICE, NOTES, WALL], [TRIMMER, ARCHIVE]);
});

test('E4: a Blocked Task brings its blocker along, and the blocker takes it off again', async ({
  page,
}) => {
  skipNearMidnight(test);
  const report = 'Finish the report';
  const surface = 'Measure the surface';
  const plasterer = 'Find a plasterer';
  await seedTask(page, { title: report, importance: Importance.High, estimateMinutes: 60 });
  const surfaceId = await seedTask(page, {
    title: surface,
    importance: Importance.Normal,
    estimateMinutes: 15,
  });
  const plastererId = await seedTask(page, {
    title: plasterer,
    importance: Importance.Normal,
    estimateMinutes: 15,
  });
  await addBlocker(page, plastererId, surfaceId);
  await openToday(page);
  await expect(aboveTitles(page)).toHaveText([report]);
  const note = (title: string): Locator => item(page, title).locator('.asys-plan-row__note');
  await expect(note(plasterer)).toHaveText(`Blocked by ${surface}`);

  await addButton(page, plasterer).click();
  await expect(aboveTitles(page)).toHaveText([report, surface, plasterer]);
  await expect(page.locator('.today__announcement')).toHaveText(
    `${plasterer} is in today, with ${surface}.`,
  );
  await expect(note(plasterer)).toHaveText(`After ${surface}`);
  await expect(line(page)).toHaveText('1 h 30 of 1 h, 30 min over');

  await takeOffButton(page, surface).click();
  await expect(aboveTitles(page)).toHaveText([report]);
  await expect(belowTitles(page)).toHaveText([surface, plasterer]);
  await expect(page.locator('.today__announcement')).toHaveText(
    `${surface} is not in today. ${plasterer} went with it.`,
  );
  await expect(note(plasterer)).toHaveText(`Blocked by ${surface}`);
});

test('E5: the last Done finishes the day, Undo takes it back, and a reload shows it still', async ({
  page,
}) => {
  skipNearMidnight(test);
  await openLastPlanned(page);
  const before = planLink(page, 'Today: 1 of 2 Tasks Done, 40 min of 1 h');
  await expect(before).toBeVisible();

  await doneOnTopPick(page).click();
  await expectDayFinish(page);
  await expect(page.locator('.now__announcement')).toHaveText('Today is done: 2 Tasks, 40 min.');
  await expect.poll(() => finishAnimations(page)).toBeGreaterThan(0);
  await expect(before).toHaveCount(0);

  await undoButton(page).click();
  await expect(finish(page)).toHaveCount(0);
  await expect(topTitle(page)).toHaveText(NOTES);
  await expect(before).toBeVisible();

  // The same Done again is celebrated again.
  await resetFinishAnimations(page);
  await doneOnTopPick(page).click();
  await expectDayFinish(page);
  await expect.poll(() => finishAnimations(page)).toBeGreaterThan(0);

  await endUndoWindow(page);
  await page.reload();
  await expectDayFinish(page);
  // Time for a celebration to show itself, were there one.
  await sleep(500);
  expect(await finishAnimations(page)).toBe(0);
  await expect(page.locator('article.asys-top-pick')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Today: / })).toHaveCount(0);

  await clickAtCentre(page.getByRole('link', { name: 'Pick more Tasks', exact: true }));
  await expect(page).toHaveURL(/\/today$/);
  await expect(heading(page, "Today's Tasks")).toBeVisible();
});

test("E6: one Area's part is finished while the plan goes on", async ({ page }) => {
  skipNearMidnight(test);
  const work = await areaId(page, 'Work');
  const first = await seedTask(page, {
    title: INVOICE,
    areaId: work,
    importance: Importance.High,
    estimateMinutes: 25,
  });
  const second = await seedTask(page, {
    title: WALL,
    areaId: work,
    importance: Importance.Normal,
    estimateMinutes: 15,
  });
  const free = await seedTask(page, {
    title: TRIMMER,
    importance: Importance.Low,
    estimateMinutes: 15,
  });
  await setDayPlan(page, { date: localToday().date, minutes: 60, taskIds: [first, second, free] });
  await completeTask(page, first);
  await page.clock.install();
  await page.reload();
  // Picked, so Work's Tasks are ranked whatever the hour.
  await page.getByRole('combobox', { name: 'Current Area' }).selectOption({ label: 'Work' });
  await expect(topTitle(page)).toHaveText(WALL);

  await doneOnTopPick(page).click();
  await expect(finish(page)).toHaveCount(1);
  await expect(finish(page).getByRole('heading', { name: 'Work is done for today' })).toBeVisible();
  await expect(finish(page).getByText('2 Tasks, 40 min', { exact: true })).toBeVisible();
  await expect(page.locator('.now__announcement')).toHaveText(
    'Work is done for today: 2 Tasks, 40 min.',
  );
  await expect(topTitle(page)).toHaveText(TRIMMER);
  await expect(planLink(page, 'Today: 2 of 3 Tasks Done, 55 min of 1 h')).toBeVisible();

  await endUndoWindow(page);
  await expect(finish(page)).toHaveCount(0);
  await expect(topTitle(page)).toHaveText(TRIMMER);
});

test('E7: Triage with Add to today joins the Day plan, and Undo takes it out again', async ({
  page,
}) => {
  skipNearMidnight(test);
  const today = localToday().date;
  const planned = await seedTask(page, {
    title: INVOICE,
    importance: Importance.High,
    estimateMinutes: 15,
  });
  await setDayPlan(page, { date: today, minutes: 60, taskIds: [planned] });
  const dentist = await captureTask(page, { title: 'Book the dentist' });
  await captureTask(page, { title: 'Order bike lights' });
  await page.clock.install();
  await page.goto('/inbox');

  const card = page.getByRole('region', { name: 'Task to triage' });
  const title = card.getByRole('textbox', { name: 'Title' });
  const tick = card.getByRole('checkbox', { name: 'Add to today' });
  const total = card.locator('.asys-triage__today-total');
  const triage = page.locator('footer.inbox__actions').getByRole('button', { name: /^Triage/ });

  await expect(title).toHaveValue('Book the dentist');
  await expect(tick).not.toBeChecked();
  await expect(total).toHaveText('15 min of 1 h');
  await card.getByRole('button', { name: 'Normal', exact: true }).click();
  await card.getByRole('button', { name: '25 min', exact: true }).click();
  await expect(total).toHaveText('40 min of 1 h');
  await tick.check();
  await triage.click();

  // The next card counts the held Task in the Day plan, and starts unticked.
  await expect(title).toHaveValue('Order bike lights');
  await expect(tick).not.toBeChecked();
  await expect(total).toHaveText('40 min of 1 h');

  await page.locator('.shell__undo').getByRole('button', { name: 'Undo' }).click();
  await expect(title).toHaveValue('Book the dentist');
  await expect(tick).toBeChecked();
  // Still in the plan it would count twice.
  await expect(total).toHaveText('40 min of 1 h');
  expect(await storedPlan(page)).toEqual(plan(today, 60, [planned]));

  await triage.click();
  await expect(title).toHaveValue('Order bike lights');
  const sent = await endUndoWindow(page);
  expect(sent).toMatchObject({ _tag: 'TriageTask', taskId: dentist, addToDayPlan: today });
  await expect.poll(() => storedPlan(page)).toEqual(plan(today, 60, [planned, dentist]));
});

test('E8: an Overdue Task outside the Day plan waits in a closed section on Now', async ({
  page,
}) => {
  skipNearMidnight(test);
  const today = localToday().date;
  const planned = await seedTask(page, {
    title: INVOICE,
    importance: Importance.Normal,
    estimateMinutes: 15,
  });
  const permit = await seedTask(page, {
    title: 'Renew the permit',
    importance: Importance.Low,
    estimateMinutes: 25,
    due: { date: addDays(today, -1) },
  });
  await setDayPlan(page, { date: today, minutes: 60, taskIds: [planned] });
  await page.reload();
  await expect(topTitle(page)).toHaveText(INVOICE);

  const section = page.getByRole('region', { name: "Not in today's plan" });
  const header = section.getByRole('button', { name: /Not in today's plan/ });
  await expect(header).toContainText('1 Overdue');
  await expect(header).toHaveAttribute('aria-expanded', 'false');
  await expect(rowTitles(page)).toHaveCount(0);

  await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
  const row = section.locator('a.asys-task-row');
  await expect(row.locator('.asys-task-row__title')).toHaveText(['Renew the permit']);
  await expect(row.locator('asys-status-badge')).toHaveText('Overdue');

  await row.click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${permit}$`));
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Renew the permit');
});

test('E9: a change to the Day plan shows in another tab after its poll', async ({
  page,
  context,
}) => {
  skipNearMidnight(test);
  const today = localToday().date;
  const first = await seedTask(page, {
    title: INVOICE,
    importance: Importance.High,
    estimateMinutes: 15,
  });
  const second = await seedTask(page, {
    title: WALL,
    importance: Importance.Normal,
    estimateMinutes: 15,
  });
  const third = await seedTask(page, {
    title: NOTES,
    importance: Importance.Normal,
    estimateMinutes: 15,
  });
  await setDayPlan(page, { date: today, minutes: 60, taskIds: [first, second] });
  // The second tab shares the context, and so the clock that drives its 15 s poll.
  await page.clock.install();
  await page.goto('/today');
  const other = await context.newPage();
  await other.goto('/now');
  await expect(planLink(other, 'Today: 0 of 2 Tasks Done, 30 min of 1 h')).toBeVisible();

  await addButton(page, NOTES).click();
  await expect(aboveTitles(page)).toHaveText([INVOICE, WALL, NOTES]);
  await expect.poll(() => storedPlan(page)).toEqual(plan(today, 60, [first, second, third]));

  await other.clock.fastForward(15_000);
  await expect(planLink(other, 'Today: 0 of 3 Tasks Done, 45 min of 1 h')).toBeVisible();
  await expect(rowTitles(other)).toHaveText([WALL, NOTES]);
});

test('E10: under reduced motion the finish shows with no animation of its own', async ({
  page,
}) => {
  skipNearMidnight(test);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLastPlanned(page);

  await doneOnTopPick(page).click();
  await expectDayFinish(page);
  await expect(page.locator('.now__announcement')).toHaveText('Today is done: 2 Tasks, 40 min.');
  // Time for an animation to show itself, were there one.
  await sleep(500);
  expect(await finishAnimations(page)).toBe(0);
});

test.describe('at 320 px', () => {
  test.use({ viewport: { width: 320, height: 700 } });

  const expectNoSidewaysScroll = async (page: Page, when: string): Promise<void> => {
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
      bodyScroll: document.body.scrollWidth,
    }));
    expect(widths.scroll, `${when}: documentElement scrollWidth`).toBeLessThanOrEqual(
      widths.client,
    );
    expect(widths.bodyScroll, `${when}: body scrollWidth`).toBeLessThanOrEqual(widths.client);
    // Clipping would hide an overflow from the widths above, so each row's button must be on screen too.
    for (const button of await page.locator('.asys-plan-row__move').all()) {
      const box = await button.boundingBox();
      if (box === null) throw new Error('a move button has no box');
      expect(box.x + box.width, `${when}: a move button`).toBeLessThanOrEqual(widths.client);
    }
  };

  test('E11: Today does not scroll sideways, before and after starting', async ({ page }) => {
    skipNearMidnight(test);
    const long = 'https://example.com/a/very/long/path/without/any/break/at/all/1234567890';
    const work = await areaId(page, 'Work');
    const personal = await areaId(page, 'Personal');
    const first = await seedTask(page, {
      title: long,
      areaId: personal,
      importance: Importance.High,
      estimateMinutes: 15,
      due: { date: addDays(localToday().date, -1) },
    });
    await seedTask(page, { title: WALL, importance: Importance.Normal, estimateMinutes: 25 });
    const blocked = await seedTask(page, {
      title: `${long}/blocked`,
      areaId: work,
      importance: Importance.Normal,
      estimateMinutes: 120,
    });
    await addBlocker(page, blocked, first);
    const later = await seedTask(page, {
      title: `${long}/later`,
      importance: Importance.Low,
      estimateMinutes: 25,
    });
    await editTask(page, later, { availableFrom: { date: addDays(localToday().date, 1) } });
    await openToday(page);
    await expect(aboveTitles(page)).toHaveText([long, WALL]);
    await expect(belowTitles(page)).toHaveText([`${long}/blocked`]);
    const notPossible = page.getByRole('region', { name: 'Not possible today' });
    await notPossible.getByRole('button', { name: /Not possible today/ }).click();
    await expect(notPossible.locator('a.asys-task-row')).toBeVisible();
    await expectNoSidewaysScroll(page, 'before starting');

    await clickAtCentre(startButton(page));
    await expect(page).toHaveURL(/\/now$/);
    await expect.poll(() => storedPlan(page)).not.toBeNull();
    await completeTask(page, first);
    await page.goto('/today');
    await expect(heading(page, "Today's Tasks")).toBeVisible();
    await expect(page.locator('.asys-plan-row__title--done')).toHaveCount(1);
    await expectNoSidewaysScroll(page, 'after starting');
  });
});
