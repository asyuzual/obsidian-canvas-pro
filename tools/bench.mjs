// node tools/bench.mjs /path/to/unmodified/project
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import {existsSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import process from 'node:process';
import {resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {buildSync} from 'esbuild';
import {ChangeSet, Text} from '@codemirror/state';

async function load(directory) {
  const bundle = buildSync({
    stdin: {
      contents: [
        'ink-layer',
        'text-anchor',
        'margin-anchor',
        'recall-items',
        'nested-preview-files',
        'table-headers',
      ]
        .filter(name => existsSync(resolve(directory, 'src', name + '.ts')))
        .map(name => "export * from './src/" + name + "';")
        .join('\n'),
      resolveDir: resolve(directory),
      loader: 'ts',
    },
    format: 'esm',
    nodePaths: [resolve('node_modules')],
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
const warmups = 6;
const trials = 11;
function measure(name, count, setup) {
  // Rendering and fixture allocation are outside the timer. The setup
  // function specifies whether the first query builds a fresh index.
  const fixtures = versions.map(setup);
  const expected = fixtures[0].run();
  assert.deepEqual(fixtures[1].run(), expected, name);
  const samples = [[], []];
  for (let i = 0; i < warmups + trials; i++) {
    for (const j of [i % 2, 1 - (i % 2)]) {
      const {run, reset} = fixtures[j];
      reset?.();
      const start = performance.now();
      const output = run();
      const ms = performance.now() - start;
      assert.deepEqual(output, expected, name);
      if (i >= warmups) samples[j].push(ms);
      assert.equal(output.length, count);
    }
  }
  const median = values =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const [before, after] = samples.map(median);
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

for (const [size, dense, pointCount = 48] of [
  [16, false],
  [2500, false],
  [500, true],
  [128, true, 2048],
]) {
  const strokes = Array.from({length: size}, (_, i) => ({
    id: String(i),
    width: 2,
    points: Array.from({length: pointCount}, (_, j) => [
      (dense ? 0 : (i % 50) * 180) + j * 2,
      (dense ? 0 : Math.floor(i / 50) * 100) + Math.round(8 * Math.sin(j / 5)),
    ]),
  }));
  for (const mode of ['first', 'gesture', 'gesture incl. first']) {
    const queries = Array.from({length: mode === 'first' ? 1 : 320}, (_, k) => {
      const [x, y] = strokes[(k * 37 + 11) % size].points[k % pointCount];
      return [x, y + (k % 2 ? 0 : 40)];
    });
    measure(
      'eraser ' +
        size +
        ' x ' +
        pointCount +
        (dense ? ' dense' : ' spread') +
        ' ' +
        mode,
      queries.length,
      api => {
        let layer;
        const reset = () => {
          layer = surface(api).layer;
          layer.show(strokes);
        };
        reset();
        return {
          reset: mode === 'gesture' ? undefined : reset,
          run: () => queries.map(([x, y]) => layer.hit(x, y)?.id),
        };
      },
    );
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

// Simulate undo replacing the element of one mounted card per batch.
for (const size of [50, 5000]) {
  if (!versions.every(api => api.reviewCards)) break;
  for (const count of [3, null]) {
    const scope = count ? 'scope ' + count : 'whole board';
    measure('review remount ' + size + ' ' + scope, 64, api => {
      const canvasEl = {};
      const cards = Array.from({length: size}, (_, i) => ({
        id: String(i),
        nodeEl: {parentElement: canvasEl},
      }));
      const nodes = new Map(cards.map(node => [node.id, node]));
      const selected = count
        ? new Set(cards.slice(0, count).map(c => c.id))
        : null;
      const board = {nodes, canvasEl};
      return {
        run() {
          const resolve = api.reviewCards(board, selected);
          return Array.from({length: 64}, (_, i) => {
            const id = String(i % (count ?? size));
            const nodeEl = {parentElement: canvasEl};
            nodes.set(id, {id, nodeEl});
            return resolve([nodeEl]).map(node => node.id);
          });
        },
      };
    });
  }
}

// Metadata alone cannot affect a whole-file preview.
for (const size of [8, 250]) {
  if (!versions.every(api => api.PreviewFiles)) break;
  const fixtures = new Map();
  for (const api of versions) {
    let renders = 0;
    const files = new api.PreviewFiles(async () => 'content');
    for (let i = 0; i < size; i++)
      files.watch('note.md', false, () => renders++);
    fixtures.set(api, {files, count: () => renders});
  }
  await setImmediate();
  measure('preview metadata ' + size + ' whole-file links', 500, api => {
    const {files, count} = fixtures.get(api);
    assert.equal(count(), size);
    return {
      run: () =>
        Array.from({length: 500}, () => {
          files.invalidate('note.md', true);
          return count();
        }),
    };
  });
  await setImmediate();
  for (const {count} of fixtures.values()) assert.equal(count(), size);
}

for (const size of [10, 1000, 10000]) {
  if (!versions.every(api => api.headerHistory)) break;
  const original = Text.of(
    '| A |\n| --- |\n| B |\n\n'.repeat(size).split('\n'),
  );
  const headers = Array.from({length: size}, (_, i) => ({
    line: 4 * i,
    row: false,
    column: i % 2 === 0,
  }));
  const remove = ChangeSet.of({from: 0, to: original.length}, original.length);
  const empty = remove.apply(original);
  const restore = remove.invert(original);
  const restored = restore.apply(empty);
  measure('undo table deletion ' + size, size, api => {
    const history = api.headerHistory();
    const reset = () =>
      assert.deepEqual(history(headers, original, empty, remove, false), []);
    reset();
    return {reset, run: () => history([], empty, restored, restore, true)};
  });
}

// Unanchored comments from older canvases must not pick a random copy.
for (const copies of [1, 16, 2000]) {
  if (!versions.every(api => api.locateMargin)) break;
  const quote = 'Thread';
  const source = 'Thread.sleep();\n'.repeat(copies);
  const bare = {quote, id: 'legacy', text: 'comment'};
  measure('legacy comment matches ' + copies, 250, api => ({
    run: () => Array.from({length: 250}, () => api.locateMargin(source, bare)),
  }));
}

// A once-unique highlight may later reappear in pasted source code.
for (const copies of [1, 2000]) {
  const initial = 'while (ready) Thread.yield();';
  const at = initial.indexOf('Thread');
  const selected = versions[0].describeQuote(initial, at, at + 6);
  const source = 'Thread.sleep();\n'.repeat(copies) + initial;
  measure('ink anchor after paste ' + copies, 250, api => ({
    run: () =>
      Array.from({length: 250}, () => api.locateText(source, selected)),
  }));
}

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
  JSON.stringify(
    {node: process.version, arch: process.arch, warmups, trials, results},
    null,
    2,
  ),
);
