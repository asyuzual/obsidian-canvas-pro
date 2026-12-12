import {test} from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {check} from './property';
import {parseScale} from './viewport';

void test('only complete positive finite scale tokens parse', () =>
  check(
    fc.property(
      fc.double({min: 1e-8, max: 1e4, noNaN: true}),
      fc.integer(),
      (s, x) => {
        const transform = `translate(${x}px, 291.5px) scale(${s}) translate(-19px, 0)`;
        assert.equal(parseScale(transform), s);
        assert.equal(parseScale(`scale( ${s}, ${s} )`), s);
        for (const bad of [
          'translate(1px)',
          'scale(0)',
          'scale(1e999)',
          `notscale(${s})`,
          `scale(${s}`,
          `scale(${s}bad)`,
          `scale(-${s})`,
        ])
          assert.equal(parseScale(bad), null);
      },
    ),
  ));
