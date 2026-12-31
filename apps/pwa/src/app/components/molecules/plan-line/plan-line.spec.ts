// SPDX-License-Identifier: EUPL-1.2
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { PlanLine } from './plan-line';

@Component({
  imports: [PlanLine],
  template: `<asys-plan-line [text]="text()" [over]="over()" />`,
})
class Host {
  readonly text = signal('55 min of 1 h');

  readonly over = signal(false);
}

const setup = async () => {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();

  const line = (): HTMLElement => fixture.nativeElement.querySelector('asys-plan-line');
  const shown = (): string => (line().textContent ?? '').replace(/\s+/g, ' ').trim();
  const warning = (): Element | null =>
    line().querySelector('asys-icon svg[data-icon="circle-exclamation"]');
  const textNode = (text: string): Node | null => {
    const walker = document.createTreeWalker(line(), NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();

    while (node !== null && !(node.textContent ?? '').includes(text)) {
      node = walker.nextNode();
    }

    return node;
  };

  return { fixture, host: fixture.componentInstance, line, shown, warning, textNode };
};

describe('PlanLine', () => {
  it('shows the total it is given', async () => {
    const { shown } = await setup();

    expect(shown()).toBe('55 min of 1 h');
  });

  it('draws no warning icon while the total is not over', async () => {
    const { warning } = await setup();

    expect(warning()).toBeNull();
  });

  it('puts the warning icon before the text when over, so colour is not alone', async () => {
    const { fixture, host, shown, warning, textNode } = await setup();

    host.text.set('1 h 10 of 1 h, 10 min over');
    host.over.set(true);
    await fixture.whenStable();

    const icon = warning();
    const text = textNode('1 h 10 of 1 h, 10 min over');

    expect(shown()).toBe('1 h 10 of 1 h, 10 min over');
    expect(icon).not.toBeNull();
    expect(text).not.toBeNull();
    expect(
      (icon as Element).compareDocumentPosition(text as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('takes the warning icon away again once it is no longer over', async () => {
    const { fixture, host, warning } = await setup();

    host.over.set(true);
    await fixture.whenStable();
    host.over.set(false);
    await fixture.whenStable();

    expect(warning()).toBeNull();
  });
});
