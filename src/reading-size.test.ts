import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {Cleanup} from './lifecycle';
import {CardTypography, editorMetrics} from './reading-size';

function fixture() {
  const cleanup = new Cleanup();
  const props = new Map<string, string>();
  const pending = new Map<number, () => void>();
  const probe = {display: 'block', paddingTop: '0px', paddingBottom: '0px'};
  const font = {fontSize: '16px'};
  let id = 0;
  let probes = 0;
  const win = {
    getComputedStyle: (element: unknown) =>
      element === preview ? font : probe,
    requestAnimationFrame(callback: () => void) {
      pending.set(++id, callback);
      return id;
    },
    cancelAnimationFrame: (frame: number) => pending.delete(frame),
  };
  const preview = {
    ownerDocument: {defaultView: win},
    createSpan() {
      probes++;
      return {remove: () => probes--};
    },
  } as unknown as HTMLElement;
  const root = {
    style: {setProperty: props.set.bind(props)},
    querySelector: () => null,
  } as unknown as HTMLElement;
  const refresh = editorMetrics(preview, root, cleanup);
  function tick() {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) callback();
    assert.equal(probes, 0);
  }
  return {refresh, tick, cleanup, pending, props, probe, font};
}

void test('delayed CSS never overwrites valid dimensions with unstyled measurements', () =>
  check(
    fc.property(
      fc.nat(7),
      fc.integer({min: 1, max: 8}),
      fc.integer({min: 10, max: 80}),
      fc.nat(150),
      (delay, refreshes, size, gap) => {
        const {refresh, tick, pending, props, probe, font} = fixture();
        for (let i = 0; i < refreshes; i++) refresh();
        for (let i = 0; i < delay; i++) tick();
        assert.equal(props.size, 0);
        assert.equal(pending.size, 1);
        Object.assign(probe, {
          display: 'none',
          paddingTop: gap / 2 + 'px',
          paddingBottom: '37.5px',
        });
        font.fontSize = size + 'px';
        tick();
        assert.equal(pending.size, 0);
        assert.equal(props.get('--canvas-lod-reading-size'), font.fontSize);
        assert.equal(props.get('--canvas-lod-p-gap'), probe.paddingTop);
        assert.equal(
          props.get('--canvas-lod-heading-gap'),
          probe.paddingBottom,
        );
        probe.display = 'block';
        probe.paddingTop = '0px';
        refresh();
        assert.equal(props.get('--canvas-lod-p-gap'), gap / 2 + 'px');
        probe.display = 'none';
        tick();
        assert.equal(props.get('--canvas-lod-p-gap'), '0px');
      },
    ),
  ));

void test('missing styles have bounded retries and closing the card cancels the pending measurement', () => {
  const {refresh, tick, pending, cleanup, props, probe} = fixture();
  refresh();
  for (let i = 0; i < 12; i++) tick();
  assert.equal(pending.size, 0);
  refresh();
  assert.equal(pending.size, 1);
  cleanup.dispose();
  probe.display = 'none';
  tick();
  assert.equal(pending.size, 0);
  assert.equal(props.size, 0);
});

void test('only the current preview can measure a card after theme changes', () =>
  check(
    fc.property(
      fc.array(fc.constantFrom('first', 'second', 'absent', 'theme', 'close'), {
        minLength: 1,
        maxLength: 32,
      }),
      changes => {
        let current: 'first' | 'second' | 'absent' = 'absent';
        const expected: string[] = [];
        const measured: string[] = [];
        const classes = new Set<string>();
        const classList = {
          add: () => {},
          remove: () => {},
          contains: (key: string) => classes.has(key),
          toggle: () => {},
        };
        const layer = {classList, ownerDocument: {}} as unknown as HTMLElement;
        const make = (key: string) => ({
          ownerDocument: {
            defaultView: {getComputedStyle: () => ({display: 'none'})},
          },
          createSpan() {
            measured.push(key);
            return {remove() {}};
          },
        });
        const previews = {
          first: make('first'),
          second: make('second'),
          absent: null,
        };
        const node = {
          classList,
          querySelector: () => previews[current],
        } as unknown as HTMLElement;
        const doc = {
          classList,
          style: {setProperty() {}, removeProperty() {}},
          querySelector: () => null,
        } as unknown as HTMLElement;
        const type = new CardTypography(layer);
        let binding = type.attach(node, doc);
        for (const change of changes) {
          if (change === 'close') {
            binding.destroy();
            current = 'absent';
            type.refresh();
            binding = type.attach(node, doc);
          } else if (change === 'theme') {
            if (current !== 'absent') expected.push(current);
            type.refresh();
          } else {
            if (change !== current && change !== 'absent')
              expected.push(change);
            current = change;
            binding.refresh();
          }
        }
        binding.destroy();
        type.refresh();
        type.destroy();
        assert.deepEqual(measured, expected);
      },
    ),
  ));
