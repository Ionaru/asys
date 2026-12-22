// SPDX-License-Identifier: EUPL-1.2
import { Importance } from '@asys/domain';
import { describe, expect, it } from 'vitest';
import { importanceOf, importantOf } from './importance-columns';

// The previous release reads and writes only `tasks.important`, so that column
// decides whenever the two disagree.

describe('importanceOf', () => {
  it.each([
    [null, null, null],
    [null, Importance.High, null],
    [null, Importance.Normal, null],
    [null, Importance.Low, null],
    [false, null, Importance.Low],
    [false, Importance.High, Importance.Low],
    [false, Importance.Normal, Importance.Low],
    [false, Importance.Low, Importance.Low],
    [true, null, Importance.Normal],
    [true, Importance.Normal, Importance.Normal],
    [true, Importance.Low, Importance.Normal],
    [true, Importance.High, Importance.High],
  ])('reads important %s with importance %s as %s', (important, importance, expected) => {
    expect(importanceOf(important, importance)).toBe(expected);
  });
});

describe('importantOf', () => {
  it.each([
    [Importance.High, true],
    [Importance.Normal, true],
    [Importance.Low, false],
    [null, null],
  ])('stores %s as important %s', (importance, expected) => {
    expect(importantOf(importance)).toBe(expected);
  });
});
