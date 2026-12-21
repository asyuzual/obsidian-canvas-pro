// node tools/bench-embeds.mjs
// Time the subscription -> card lookup path. Both readers get the same
// in-memory JSON. File I/O, Markdown rendering and frame scheduling excluded.
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import {performance} from 'node:perf_hooks';
import {buildSync} from 'esbuild';

const result = buildSync({
  stdin: {
    contents: ['card-embed-cache', 'card-embed-data', 'nested-preview-files']
      .map(name => "export * from './src/" + name + "';")
      .join('\n'),
    resolveDir: '.',
    loader: 'ts',
  },
  format: 'esm',
  platform: 'node',
  bundle: true,
  write: false,
});
const {SavedCardIndexes, savedCards, PreviewFiles} = await import(
  'data:text/javascript;base64,' +
    Buffer.from(result.outputFiles[0].contents).toString('base64')
);
const id = 'ddfc4fde-597b-4d87-950d-605db2c29387';
const nodes = Array.from({length: 5000}, (_, i) => ({
  id: 'card-' + i,
  type: 'text',
  x: (i % 100) * 400,
  y: Math.floor(i / 100) * 250,
  width: 375,
  height: 200,
  text:
    '# Card ' +
    i +
    '\n\n' +
    'Thread synchronization and memory ordering. '.repeat(5),
}));
const target = nodes[nodes.length - 1];
Object.assign(target, {
  canvasProId: id,
  canvasProNode: target.id,
  text: 'version-A',
});
const a = JSON.stringify({nodes, edges: []});
const versions = [a, a.replace('version-A', 'version-B')];
const file = {
  path: 'bench.canvas',
  stat: {size: Buffer.byteLength(a), mtime: 1},
};

async function run(cached, editEvery, count) {
  let revision = 0;
  const read = () => Promise.resolve(versions[revision]);
  const indexes = new SavedCardIndexes(read);
  const previews = new PreviewFiles(async () =>
    cached ? indexes.get(file) : savedCards(await read()),
  );
  function visit() {
    return new Promise((resolve, reject) => {
      let received = 0;
      const stops = [];
      const render = lookup => {
        try {
          const card = lookup(id, target.id);
          assert.equal(card.text, revision ? 'version-B' : 'version-A');
        } catch (error) {
          reject(error);
          return;
        }
        if (++received === 2) {
          for (const stop of stops) stop();
          resolve();
        }
      };
      for (let i = 0; i < 2; i++)
        stops.push(previews.watch(file.path, false, render));
    });
  }
  await visit();
  const start = performance.now();
  for (let i = 1; i <= count; i++) {
    if (editEvery && i % editEvery === 0) {
      revision = 1 - revision;
      if (cached) indexes.invalidate(file.path);
      previews.invalidate(file.path);
    }
    await visit();
  }
  return (performance.now() - start) / count;
}

for (const [name, editEvery, count] of [
  ['unchanged', 0, 40],
  ['edit every 10 visits', 10, 30],
  ['edit every visit', 1, 8],
]) {
  const times = [[], []];
  for (let round = 0; round < 10; round++) {
    for (const cached of round % 2 ? [1, 0] : [0, 1]) {
      const ms = await run(cached, editEvery, count);
      if (round) times[cached].push(ms);
    }
  }
  const [before, after] = times.map(rows => rows.sort((x, y) => x - y)[4]);
  console.log(name, {
    beforeMs: before.toFixed(5),
    afterMs: after.toFixed(5),
    speedup: (before / after).toFixed(1),
  });
}
