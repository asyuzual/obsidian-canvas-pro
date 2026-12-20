import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {drafts, recovery} from './comment-recovery';

function storage(initial: unknown = null) {
  let value = initial;
  return {
    loadLocalStorage: () => structuredClone(value),
    saveLocalStorage: (key: string, row: unknown) => {
      value = structuredClone(row);
    },
  };
}

const source = {card: 'a', path: 'A.canvas', quote: 'hello'};
void test('recovery retries and clearing one pane never erase another draft of the same comment', () =>
  check(
    fc.property(
      fc.array(fc.string(), {minLength: 1, maxLength: 8}),
      fc.string(),
      (changes, other) => {
        const app = storage();
        const a = recovery(app, source);
        const b = recovery(app, source);
        b.save(other);
        for (const text of changes) assert.ok(a.save(text));
        const restored = storage(app.loadLocalStorage());
        assert.deepEqual(
          drafts(restored).map(d => d.text),
          [changes.at(-1), other],
        );
        a.clear();
        a.clear();
        assert.deepEqual(
          drafts(app).map(d => d.text),
          [other],
        );
        b.clear();
        assert.deepEqual(drafts(app), []);
      },
    ),
  ));

void test('an unsupported recovery format cannot be destroyed by a retry', () =>
  check(
    fc.property(fc.jsonValue(), value => {
      const app = storage({version: 2, value});
      assert.throws(() => recovery(app, source).save('x'));
      assert.deepEqual(app.loadLocalStorage(), {version: 2, value});
    }),
  ));
