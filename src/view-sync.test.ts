import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {ViewSync} from './view-sync';

const events = fc.array(
  fc.constantFrom(
    'layout',
    'open',
    'active',
    'rename',
    'command',
    'tick',
    'unload',
  ),
  {minLength: 1, maxLength: 60},
);

void test('one reconciliation per burst sees the latest workspace before any command', () =>
  check(
    fc.asyncProperty(events, async actions => {
      // The oracle records only the last revision since the previous boundary.
      const expected: number[] = [];
      const seen: number[] = [];
      let revision = 0;
      let stopped = false;
      const sync = new ViewSync(() => seen.push(revision));
      const boundary = () => {
        if (!stopped && revision && expected.at(-1) !== revision)
          expected.push(revision);
      };
      for (const action of actions) {
        switch (action) {
          case 'tick':
            boundary();
            await Promise.resolve();
            break;
          case 'command':
            boundary();
            sync.flush();
            break;
          case 'unload':
            stopped = true;
            sync.destroy();
            break;
          default:
            revision++;
            sync.request();
        }
        assert.equal(seen.length, expected.length);
      }
      boundary();
      await Promise.resolve();
      assert.deepEqual(seen, expected);
      sync.destroy();
    }),
  ));

void test('events raised by a reconciliation are delivered once without recursion', () =>
  check(
    fc.asyncProperty(
      fc.integer({min: 1, max: 25}),
      fc.boolean(),
      async (burst, unload) => {
        let calls = 0;
        const sync = new ViewSync(() => {
          if (++calls !== 1) return;
          for (let i = 0; i < burst; i++) sync.request();
          sync.flush();
          assert.equal(calls, 1);
          if (unload) sync.destroy();
        });
        sync.request();
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(calls, unload ? 1 : 2);
        sync.destroy();
      },
    ),
  ));

void test('a failed synchronous flush does not wedge later work or run an old task twice', async () => {
  let calls = 0;
  const sync = new ViewSync(() => {
    if (++calls === 1) throw Error('host');
  });
  sync.request();
  assert.throws(() => sync.flush(), /host/);
  sync.request();
  await Promise.resolve();
  assert.equal(calls, 2);
});
