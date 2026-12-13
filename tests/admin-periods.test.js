import assert from 'node:assert/strict';
import test from 'node:test';
import {reportingWindow, retentionWindow} from '../server/admin-periods.js';

const asIso = range => range.map(time => new Date(time).toISOString());

test('weekly reporting compares the same elapsed time in the previous week', () => {
  const window = reportingWindow(Date.parse('2026-12-08T19:30:00Z'), 'week');
  assert.deepEqual(asIso(window.current), ['2026-12-07T07:00:00.000Z', '2026-12-08T19:30:00.001Z']);
  assert.deepEqual(asIso(window.previous), ['2026-11-30T07:00:00.000Z', '2026-12-01T19:30:00.001Z']);
});

test('daily reporting matches local time across daylight saving', () => {
  const window = reportingWindow(Date.parse('2026-03-08T18:00:00Z'), 'day');
  assert.deepEqual(asIso(window.current), ['2026-03-08T07:00:00.000Z', '2026-03-08T18:00:00.001Z']);
  assert.deepEqual(asIso(window.previous), ['2026-03-07T07:00:00.000Z', '2026-03-07T19:00:00.001Z']);
});

test('retention windows clamp anniversaries to the end of shorter months', () => {
  const range = retentionWindow(Date.parse('2026-01-31T19:00:00Z'), 1);
  assert.deepEqual(asIso(range), ['2026-04-30T06:00:00.000Z', '2026-05-07T06:00:00.000Z']);
});
