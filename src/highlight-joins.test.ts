import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {clearHighlightJoins, syncHighlightJoins} from './highlight-joins';

function part(kind = 'highlight', nextSibling: unknown = null) {
  return {
    nodeType: kind === 'text' ? 3 : 1,
    kind,
    nextSibling,
    joined: false,
    classList: {
      contains: (name: string) =>
        kind === 'end' && name === 'cm-formatting-highlight-end',
    },
    matches(selector: string) {
      if (this.kind === 'buffer') return selector === '.cm-widgetBuffer';
      if (this.kind === 'widget')
        return selector === '[contenteditable="false"]:empty';
      return (
        ['highlight', 'end'].includes(this.kind) &&
        selector.includes('.cm-highlight')
      );
    },
    toggleAttribute(_name: string, value: boolean) {
      this.joined = value;
    },
    removeAttribute() {
      this.joined = false;
    },
  };
}

void test('visible delimiters and hidden formatting widgets join only one continuous highlight', () => {
  const end = part('end', part());
  const bold = part('highlight', end);
  const buffer = part('buffer', part('widget', part('buffer', bold)));
  const first = part('highlight', buffer);
  const spans = [first, bold, end];
  const row = {querySelectorAll: () => spans} as unknown as HTMLElement;
  const joined = () => spans.map(s => s.joined);
  syncHighlightJoins(row);
  assert.deepEqual(joined(), [true, true, false]);
  // A plain-text separator must not be skipped as it would be with
  // nextElementSibling. Recycled spans must lose their old join as well.
  check(
    fc.property(
      fc.array(fc.constantFrom('text', 'plain', 'buffer', 'widget'), {
        maxLength: 12,
      }),
      kinds => {
        first.nextSibling = kinds.reduceRight(
          (next, kind) => part(kind, next),
          bold,
        );
        syncHighlightJoins(row);
        const continuous =
          !kinds.length || kinds.join(' ') === 'buffer widget buffer';
        assert.deepEqual(joined(), [continuous, true, false]);
      },
    ),
  );
  bold.kind = 'plain';
  syncHighlightJoins(row);
  assert.deepEqual(joined(), [false, false, false]);
  first.nextSibling = end;
  syncHighlightJoins(row);
  assert.ok(first.joined);
  clearHighlightJoins(row);
  assert.deepEqual(joined(), [false, false, false]);
});
