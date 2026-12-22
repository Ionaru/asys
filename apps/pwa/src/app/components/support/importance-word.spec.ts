// SPDX-License-Identifier: EUPL-1.2
import { Importance } from '@asys/domain';

import { importanceWord } from './importance-word';

describe('importanceWord', () => {
  it.each([
    [Importance.High, 'High'],
    [Importance.Normal, 'Normal'],
    [Importance.Low, 'Low'],
  ])('names %s as %s', (importance, word) => {
    expect(importanceWord(importance)).toBe(word);
  });
});
