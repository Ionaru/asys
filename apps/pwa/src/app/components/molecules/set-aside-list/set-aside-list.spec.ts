// SPDX-License-Identifier: EUPL-1.2
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Importance } from '@asys/domain';

import { type SetAsideItem, SetAsideList } from './set-aside-list';

const item = (id: string, overrides: Partial<SetAsideItem> = {}): SetAsideItem => ({
  id,
  title: `Task ${id}`,
  reason: `Reason ${id}`,
  overdue: false,
  estimate: '15 min',
  morph: false,
  ...overrides,
});

@Component({
  imports: [SetAsideList],
  template: `<ul asys-set-aside-list [items]="items()"></ul>`,
})
class Host {
  readonly items = signal<readonly SetAsideItem[]>([
    item('a'),
    item('b', { importance: Importance.High, overdue: true, morph: true }),
  ]);
}

describe('SetAsideList', () => {
  it('links each Task to its editor, in order, with the Importance only when it has one', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const host: HTMLElement = fixture.nativeElement;
    const rows = [...host.querySelectorAll('ul > li > a.asys-task-row--waiting')];

    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/tasks/a', '/tasks/b']);
    expect(
      rows.map((row) => row.querySelector('.asys-task-row__title')?.textContent?.trim()),
    ).toEqual(['Task a', 'Task b']);
    expect(rows.map((row) => row.querySelectorAll('asys-importance-label').length)).toEqual([0, 1]);
    expect(rows.map((row) => row.querySelectorAll('asys-status-badge').length)).toEqual([0, 1]);
    expect(rows.map((row) => row.querySelectorAll('[data-morph]').length)).toEqual([0, 1]);
  });
});
