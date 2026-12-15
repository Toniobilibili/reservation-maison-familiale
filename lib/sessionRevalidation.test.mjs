import assert from 'node:assert/strict';
import test from 'node:test';
import { isSessionRevalidationDue, SESSION_REVALIDATION_INTERVAL_MS } from './sessionRevalidation.ts';

test('does not revalidate the session before a month has passed', () => {
  assert.equal(isSessionRevalidationDue(1_000, 1_000 + SESSION_REVALIDATION_INTERVAL_MS - 1), false);
});

test('revalidates the session once a month has passed', () => {
  assert.equal(isSessionRevalidationDue(1_000, 1_000 + SESSION_REVALIDATION_INTERVAL_MS), true);
});

test('revalidates when no usable verification timestamp is stored', () => {
  assert.equal(isSessionRevalidationDue(0, 1_000), true);
  assert.equal(isSessionRevalidationDue(Number.NaN, 1_000), true);
});
