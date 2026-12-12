// node tools/bench.mjs /path/to/unmodified/project
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import {performance} from 'node:perf_hooks';
import process from 'node:process';
import {resolve} from 'node:path';
import {buildSync} from 'esbuild';

async function load(directory) {
  const bundle = buildSync({
    stdin: {
      contents:
        "export * from './src/ink-layer'; export * from './src/text-anchor';",
      resolveDir: resolve(directory),
      loader: 'ts',
    },
    format: 'esm',
    platform: 'node',
    bundle: true,
    write: false,
  });
  return import(
    'data:text/javascript;base64,' +
      Buffer.from(bundle.outputFiles[0].contents).toString('base64')
  );
}

assert(process.argv[2], 'Pass a directory containing the baseline src/');
const versions = [await load(process.argv[2]), await load('.')];
function surface({InkLayer}) {
  let target;
  const nodes = new Map();
  const doc = {
    defaultView: {
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
    },
    elementsFromPoint: () => (target ? [target] : []),
    createElementNS: () => ({
      ownerDocument: doc,
      dataset: {},
      setAttribute() {},
      getAttribute() {},
      appendChild() {},
      remove() {},
      getScreenCTM: () => ({
        a: 1,
        d: 1,
        inverse() {
          return this;
        },
      }),
      createSVGPoint: () => ({
        matrixTransform() {
          return this;
        },
      }),
    }),
  };
  const canvasEl = {ownerDocument: doc, prepend() {}};
  const layer = new InkLayer({canvasEl, nodes}, () => {});
  return {
    layer,
    card(i) {
      const nodeEl = {
        parentElement: canvasEl,
        classList: {contains: () => false},
        closest() {
          return this;
        },
      };
      nodes.set(String(i), {nodeEl});
      return () => {
        target = nodeEl;
        return layer.anchor(0, 0);
      };
    },
  };
}

const results = [];
function measure(name, count, setup) {
  // Rendering and fixture allocation are outside the timer. The setup
  // function specifies whether the first query builds a fresh index.
  const fixtures = versions.map(setup);
  assert.deepEqual(fixtures[0].run(), fixtures[1].run(), name);
  const samples = [[], []];
  for (let i = 0; i < 11; i++) {
    for (const j of [i % 2, 1 - (i % 2)]) {
      const {run, reset} = fixtures[j];
      reset?.();
      const start = performance.now();
      const output = run();
      const ms = performance.now() - start;
      if (i >= 2) samples[j].push(ms);
      assert.equal(output.length, count);
    }
  }
  const [before, after] = samples.map(a => a.sort((a, b) => a - b)[4]);
  const row = {
    name,
    count,
    beforeMs: before,
    afterMs: after,
    speedup: before / after,
    samples,
  };
  results.push(row);
  console.error(
    name,
    before.toFixed(3),
    after.toFixed(3),
    row.speedup.toFixed(2) + 'x',
  );
}

for (const [size, dense] of [
  [16, false],
  [2500, false],
  [500, true],
]) {
  const strokes = Array.from({length: size}, (_, i) => ({
    id: String(i),
    width: 2,
    points: Array.from({length: 48}, (_, j) => [
      (dense ? 0 : (i % 50) * 180) + j * 2,
      (dense ? 0 : Math.floor(i / 50) * 100) + Math.round(8 * Math.sin(j / 5)),
    ]),
  }));
  for (const cold of [true, false]) {
    const queries = Array.from({length: cold ? 1 : 320}, (_, k) => {
      const [x, y] = strokes[(k * 37 + 11) % size].points[k % 48];
      return [x, y + (k % 2 ? 0 : 40)];
    });
    measure(
      'eraser ' +
        size +
        (dense ? ' dense' : ' spread') +
        (cold ? ' first' : ' gesture'),
      queries.length,
      api => {
        const {layer} = surface(api);
        const reset = () => layer.show(strokes);
        reset();
        return {
          reset: cold ? reset : undefined,
          run: () => queries.map(([x, y]) => layer.hit(x, y)?.id),
        };
      },
    );
    if (size === 2500 && !cold)
      measure('eraser 2500 gesture incl. first', queries.length, api => {
        const {layer} = surface(api);
        const reset = () => layer.show(strokes);
        reset();
        return {reset, run: () => queries.map(([x, y]) => layer.hit(x, y)?.id)};
      });
  }
}

for (const sweep of [true, false])
  measure(sweep ? 'visit 2500 cards' : 'revisit one card', 2500, api => {
    const {card, layer} = surface(api);
    const visit = Array.from({length: 2500}, (_, i) => card(i));
    return {
      reset: () => layer.show([]),
      run: () => visit.map(f => (sweep ? f() : visit[0]())),
    };
  });

const paragraphs = Array.from(
  {length: 500},
  (_, i) =>
    '第' +
    i +
    '段。阅读材料中提到的变量与其前后文相互关联，以下是第' +
    i +
    '个例子。',
);
const text = paragraphs.join('\n');
const start = text.indexOf('变量', text.indexOf('第250段'));
const anchor = versions[0].describeQuote(text, start, start + 2);
for (const mode of ['first', 'repeat', 'edit'])
  measure('text ' + mode, 200, api => {
    const lookup = api.TextLookup && new api.TextLookup();
    const texts = Array.from({length: 200}, (_, i) =>
      mode === 'edit' && i % 2 ? '追加' + text : text,
    );
    return {
      run: () =>
        texts.map(t =>
          lookup && mode !== 'first'
            ? lookup.locate(t, anchor)
            : api.locateTextRange(t, anchor),
        ),
    };
  });
console.log(
  JSON.stringify({node: process.version, arch: process.arch, results}, null, 2),
);
