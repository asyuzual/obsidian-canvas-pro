import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {TFile} from 'obsidian';
import {
  checkDrawingAPI,
  drawingFileName,
  DrawingLoad,
  drawingTarget,
  selectedDrawingCard,
} from './drawing-load';
import {Cleanup} from './lifecycle';
import fc from 'fast-check';
import {check} from './property';

void test('drawing names preserve local calendar days and zero-padded time', () => {
  assert.equal(
    drawingFileName(new Date(2024, 1, 29, 0, 5, 6)),
    '手绘 2024-02-29 00.05.06.excalidraw.md',
  );
  assert.equal(
    drawingFileName(new Date(2025, 11, 31, 23, 59, 59)),
    '手绘 2025-12-31 23.59.59.excalidraw.md',
  );
});

void test('a stalled host gets only the time remaining after creation', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout']});
  const panel = new Cleanup();
  const load = new DrawingLoad(panel, {setTimeout, clearTimeout});
  t.mock.timers.tick(17500);
  assert.equal(await load.wait(Promise.resolve('file')), 'file');
  let resume!: () => void;
  const host = new Promise<void>(resolve => {
    resume = resolve;
  });
  let writes = 0;
  const result = load.wait(host).then(() => writes++);
  t.mock.timers.tick(2500);
  await assert.rejects(result);
  assert.throws(() => load.check());
  resume();
  await host;
  assert.equal(writes, 0);
  panel.dispose();
});

void test('unloading immediately interrupts a host that never resolves', async () => {
  const panel = new Cleanup();
  const load = new DrawingLoad(panel, {setTimeout, clearTimeout});
  const pending = load.wait(new Promise(() => {}));
  panel.dispose();
  await assert.rejects(pending);
  assert.throws(() => load.check());
});

function target(markdown = false) {
  const source = {path: 'board.canvas'} as TFile;
  const note = {path: 'note.md', stat: {mtime: 10, size: 4}} as TFile;
  const files = new Map([source, note].map(file => [file.path, file]));
  const data = {type: markdown ? 'file' : 'text', text: 'text', subpath: ''};
  const node = {
    id: 'A',
    file: markdown ? note : undefined,
    isEditing: false,
    getData: () => data,
  };
  const canvas = {readonly: false, nodes: new Map([[node.id, node]])};
  const check = drawingTarget(node, source, canvas, path => files.get(path));
  check(source);
  return {source, note, files, data, node, canvas, check};
}

void test('changing the source ID during drawing setup invalidates even a reused card object', () =>
  check(
    fc.property(fc.boolean(), fc.string(), (markdown, suffix) => {
      const original = target(markdown);
      const {canvas, node, source} = original;
      canvas.nodes.delete(node.id);
      node.id += ':' + suffix;
      canvas.nodes.set(node.id, node);
      assert.throws(() => original.check(source));
    }),
  ));

void test('a text card must still match the original after the editor loads', () => {
  const {check, source, data, node, canvas, files} = target();
  assert.throws(() => check({...source}));
  node.isEditing = true;
  assert.throws(() => check(source));
  node.isEditing = false;
  data.text = 'edit while loading';
  assert.throws(() => check(source));
  data.text = 'text';
  canvas.readonly = true;
  assert.throws(() => check(source));
  canvas.readonly = false;
  check(source);
  files.delete(source.path);
  assert.throws(() => check(source));
  files.set(source.path, source);
  canvas.nodes.set(node.id, {...node});
  assert.throws(() => check(source));
});

void test('in-place note revisions, renames, subpaths and replacements abort insertion', () => {
  const {check, source, note, data, files} = target(true);
  note.stat.mtime++;
  assert.throws(() => check(source));
  note.stat.mtime--;
  data.subpath = '#section';
  assert.throws(() => check(source));
  data.subpath = '';
  files.delete(note.path);
  note.path = 'other.md';
  files.set(note.path, note);
  assert.throws(() => check(source));
  note.path = 'note.md';
  files.set(note.path, {...note});
  assert.throws(() => check(source));
});

void test('only a loaded editor for the same file with a save API can accept a link', () => {
  const file = {path: 'art.excalidraw.md'} as TFile;
  const loaded = {file, excalidrawAPI: {}};
  assert.throws(() => checkDrawingAPI(loaded, file));
  const legacy = {...loaded, save: async () => {}};
  checkDrawingAPI(legacy, file);
  checkDrawingAPI(
    {...loaded, saveWithOutcome: async () => ({status: 'unchanged'})},
    file,
  );
  assert.throws(() => checkDrawingAPI({...legacy, isLoaded: false}, file));
  assert.throws(() =>
    checkDrawingAPI({...legacy, excalidrawAPI: undefined}, file),
  );
  assert.throws(() => checkDrawingAPI({...legacy, file: {...file}}, file));
});

void test('only one current, idle text or file card is eligible for an existing drawing', () =>
  check(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom('file', 'text', 'group', 'link'),
      fc.integer({min: 0, max: 3}),
      (readonly, isEditing, replaced, type, count) => {
        const node = {id: 'selected', isEditing, getData: () => ({type})};
        const nodes = new Map([[node.id, replaced ? {...node} : node]]);
        const selection = new Set(
          Array.from({length: count}, (_, i) =>
            i ? {...node, id: String(i)} : node,
          ),
        );
        const eligible =
          !readonly &&
          !isEditing &&
          !replaced &&
          count === 1 &&
          (type === 'text' || type === 'file');
        assert.equal(
          selectedDrawingCard({readonly, nodes, selection})?.node,
          eligible ? node : undefined,
        );
      },
    ),
  ));

void test('checking the drawing command does not read unrelated cards', () => {
  let reads = 0;
  const node = {
    id: 'target',
    getData() {
      reads++;
      return {type: 'text', text: '![[Sketch]]'};
    },
  };
  const nodes = new Map([[node.id, node]]);
  for (let i = 0; i < 5000; i++) {
    const id = String(i);
    nodes.set(id, {
      id,
      getData() {
        throw Error('Unrelated card was read');
      },
    });
  }
  const selected = selectedDrawingCard({
    readonly: false,
    nodes,
    selection: new Set([node]),
  });
  assert.equal(selected?.node, node);
  assert.equal(selected?.text, '![[Sketch]]');
  assert.equal(reads, 1);
});
