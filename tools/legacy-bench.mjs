// node tools/legacy-bench.mjs [unmodified-plugin-directory]
// Time the store only. Markdown layout, disk writes and rendering are excluded.
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import {resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import process from 'node:process';
import {fileURLToPath, URL} from 'node:url';
import {build} from 'esbuild';

async function load(directory) {
  const {outputFiles} = await build({
    entryPoints: [resolve(directory, 'src/ink-store.ts')],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
  });
  const source = Buffer.from(outputFiles[0].contents).toString('base64');
  return (await import('data:text/javascript;base64,' + source)).InkStore;
}

const current = await load(fileURLToPath(new URL('..', import.meta.url)));
const baseline = process.argv[2] ? await load(process.argv[2]) : current;
const cards = 5000;
const snapshots = 20;
const runs = 9;

function measure(Store, step, batch) {
  let serializations = 0;
  let saves = 0;
  const matches = new Map([['stroke', null]]);
  const updates = new Map();
  const nodes = new Map();
  const initial = [];
  for (let i = 1; i <= cards; i++) {
    const id = 'n' + i;
    let card = {id, text: id};
    if (i % step === 0) {
      updates.set(id, matches);
      card.canvasLodInk = {
        version: 1,
        strokes: [
          {
            id: 'stroke',
            width: 2,
            points: [
              [1, 2],
              [3, 4],
              [5, 6],
            ],
          },
        ],
      };
    }
    initial.push(card);
    nodes.set(id, {
      getData: () => card,
      setData(next) {
        card = next;
      },
    });
  }
  const history = {
    data: Array.from({length: snapshots}, (_, index) => ({
      index,
      nodes: initial.slice(),
    })),
    replace(snapshot) {
      this.data[snapshots - 1] = snapshot;
    },
  };
  const store = new Store({
    nodes,
    history,
    data: {},
    view: {file: {}},
    readonly: false,
    importData() {},
    clear() {},
    requestPushHistory: {run() {}},
    requestSave() {
      saves++;
    },
    getData() {
      serializations++;
      return {nodes: [...nodes.values()].map(n => n.getData())};
    },
  });
  const start = performance.now();
  if (batch) store.bindLegacyBatch(updates);
  else for (const [id, matches] of updates) store.bindLegacy(id, matches);
  const elapsed = performance.now() - start;
  store.destroy();
  assert.equal(saves, batch ? 1 : updates.size);
  assert.equal(serializations, saves);
  return {elapsed, history: history.data, serializations};
}

function median(values) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}
console.log(
  JSON.stringify({
    node: process.version,
    baseline: process.argv[2] ?? 'current single-card API',
    cards,
    snapshots,
    runs,
  }),
);
for (const step of [cards, 25, 5]) {
  const before = () => measure(baseline, step, false);
  const after = () => measure(current, step, true);
  const control = before();
  const candidate = after();
  assert.deepEqual(candidate.history, control.history);
  const oldTimes = [];
  const newTimes = [];
  for (let i = 0; i < runs; i++) {
    if (i % 2 === 0) oldTimes.push(before().elapsed);
    newTimes.push(after().elapsed);
    if (i % 2 === 1) oldTimes.push(before().elapsed);
  }
  const beforeMs = median(oldTimes);
  const afterMs = median(newTimes);
  console.log(
    JSON.stringify({
      marked: cards / step,
      beforeMs,
      afterMs,
      speedup: beforeMs / afterMs,
      serializations: [control.serializations, candidate.serializations],
    }),
  );
}
