import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {refreshSession} from './session-sync';

void test('each live feature gets one turn even if other windows or callbacks fail', t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const step = fc.record({
    active: fc.integer({min: 0, max: 3}),
    faults: fc.array(fc.integer({min: 0, max: 15}), {maxLength: 4}),
  });
  check(
    fc.property(fc.array(step, {minLength: 1, maxLength: 10}), steps => {
      warnings.mock.resetCalls();
      let failures = 0;
      for (const {active, faults} of steps) {
        for (const [index, mask] of faults.entries()) {
          const calls: number[] = [];
          const action = (bit: number) => () => {
            calls.push(bit);
            if (bit & mask) {
              failures++;
              throw Error('host callback');
            }
          };
          refreshSession(
            {
              recall: {stop: action(1)},
              retryMissing: action(2),
              comments: {sync: action(4)},
              nested: {sync: action(8)},
            },
            index === active,
          );
          assert.deepEqual(calls, index === active ? [2, 4, 8] : [1, 2, 4, 8]);
        }
      }
      assert.equal(warnings.mock.callCount(), failures);
    }),
  );
});

void test('late attachments participate immediately and a broken getter stays isolated', t => {
  t.mock.method(console, 'warn', () => {});
  let calls = 0;
  const session = {
    nested: undefined as {sync(): void} | undefined,
    get comments(): never {
      throw Error('detached');
    },
    retryMissing() {
      this.nested = {sync: () => calls++};
    },
  };
  refreshSession(session, false);
  assert.equal(calls, 1);
});
