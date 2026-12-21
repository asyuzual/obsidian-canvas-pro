import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {DrawingPreference} from './drawing-preference';
import {check} from './property';

void test('only an explicit opt-in shows the drawing button across toggles and reloads', () =>
  check(
    fc.property(
      fc.oneof(fc.jsonValue(), fc.boolean(), fc.constant('true')),
      fc.array(fc.boolean(), {maxLength: 35}),
      (initial, actions) => {
        let stored: unknown = initial;
        let writes = 0;
        const storage = {
          loadLocalStorage: () => stored,
          saveLocalStorage(_key: string, value: unknown) {
            writes++;
            stored = value;
          },
        };
        const updates: boolean[] = [];
        const load = () =>
          new DrawingPreference(storage, value => updates.push(value));
        const setting = load();
        let expected = initial === true;
        const transitions: boolean[] = [];
        assert.equal(setting.enabled, expected);
        for (const enabled of actions) {
          if (expected !== enabled) transitions.push(enabled);
          expected = enabled;
          setting.set(enabled);
          assert.equal(setting.enabled, expected);
          assert.equal(load().enabled, expected);
        }
        assert.deepEqual(updates, transitions);
        assert.equal(writes, transitions.length);
      },
    ),
  ));

void test('a failed preference write leaves all panes in the previous state', () => {
  let failed = true;
  const updates: boolean[] = [];
  const setting = new DrawingPreference(
    {
      loadLocalStorage: () => null,
      saveLocalStorage() {
        if (failed) throw new Error('Cannot persist');
      },
    },
    value => updates.push(value),
  );
  assert.throws(() => setting.set(true), /Cannot persist/);
  assert.equal(setting.enabled, false);
  assert.deepEqual(updates, []);
  failed = false;
  setting.set(true);
  assert.equal(setting.enabled, true);
  assert.deepEqual(updates, [true]);
});
