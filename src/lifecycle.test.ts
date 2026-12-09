import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Features} from './lifecycle';
import {installEdgeDisplay} from './edge-display';

void test('a missing capability and a throwing getter do not block later modules', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const host = {
    get broken(): never {
      throw new Error('private API');
    },
  };
  const features = new Features();
  const closed: string[] = [];
  features.mount('first', () => () => {
    closed.push('first');
  });
  features.mount('unsupported', () => null);
  features.mount('broken', () => host.broken);
  features.mount('second', () => ({
    destroy: () => {
      closed.push('second');
      throw new Error('closed window');
    },
  }));
  features.mount('last', () => () => {
    closed.push('last');
  });
  assert.deepEqual(features.active, ['first', 'second', 'last']);
  assert.deepEqual(features.unavailable, ['unsupported']);
  assert.deepEqual(features.failed, ['broken']);
  features.destroy();
  features.destroy();
  assert.deepEqual(closed, ['last', 'second', 'first']);
  assert.equal(warn.mock.callCount(), 2);
});

void test('an observer that fails during attachment leaves no edge styles or subscriptions', () => {
  const classes = new Set<string>();
  let disconnected = false;
  const layer = {
    classList: {
      add: (s: string) => classes.add(s),
      remove: (s: string) => classes.delete(s),
    },
    style: {removeProperty() {}},
    ownerDocument: {
      defaultView: {
        MutationObserver: class {
          observe() {
            throw new Error('detached');
          }
          disconnect() {
            disconnected = true;
          }
        },
      },
    },
  } as unknown as HTMLElement;
  assert.throws(() => installEdgeDisplay(layer), /detached/);
  assert.equal(classes.size, 0);
  assert.equal(disconnected, true);
});

void test('only missing capabilities are retried when the layout becomes ready', t => {
  t.mock.method(console, 'warn', () => {});
  const features = new Features();
  let ready = false,
    checks = 0,
    failures = 0,
    stops = 0;
  features.mount('ink', () => {
    checks++;
    return ready
      ? () => {
          stops++;
        }
      : null;
  });
  features.mount('zoom', () => {
    failures++;
    throw new Error('unsupported getter');
  });
  features.retryMissing();
  ready = true;
  features.retryMissing();
  features.retryMissing();
  assert.deepEqual(features.active, ['ink']);
  assert.deepEqual(features.unavailable, []);
  assert.equal(checks, 3);
  assert.equal(failures, 1);
  features.destroy();
  assert.equal(stops, 1);
});
