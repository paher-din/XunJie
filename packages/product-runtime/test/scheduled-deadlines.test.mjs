import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectDeadlineNotifications } from '@xunjie/product-runtime/scheduled-tasks';

const now = new Date('2026-12-06T12:00:00.000Z');
const item = (key, iso) => ({ key, at: new Date(iso) });

test('deadline selection sends the nearest upcoming reminder once', () => {
  const first = item('a', '2026-12-06T13:00:00.000Z');
  const second = item('b', '2026-12-06T14:00:00.000Z');
  assert.deepEqual(selectDeadlineNotifications([second, first], null, now), [{ candidate: first, overdue: false }]);
  assert.deepEqual(selectDeadlineNotifications([second, first], { key: 'a', at: first.at.toISOString() }, now),
    [{ candidate: second, overdue: false }]);
});

test('a missed deadline is caught up once and does not replay older misses', () => {
  const older = item('a', '2026-12-06T10:00:00.000Z');
  const latest = item('b', '2026-12-06T11:00:00.000Z');
  assert.deepEqual(selectDeadlineNotifications([older, latest], null, now), [{ candidate: latest, overdue: true }]);
  assert.deepEqual(selectDeadlineNotifications([older], { key: 'b', at: latest.at.toISOString() }, now), []);
});

test('a missed deadline and an upcoming deadline share one run, then the newer watermark wins', () => {
  const missed = item('a', '2026-12-06T11:00:00.000Z');
  const upcoming = item('b', '2026-12-06T13:00:00.000Z');
  const selected = selectDeadlineNotifications([missed, upcoming], null, now);
  assert.deepEqual(selected.map(value => [value.candidate.key, value.overdue]), [['a', true], ['b', false]]);
  assert.deepEqual(selectDeadlineNotifications([missed, upcoming], { key: 'b', at: upcoming.at.toISOString() }, now), []);
});
