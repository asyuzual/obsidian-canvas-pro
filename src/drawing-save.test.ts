import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import type {TFile} from 'obsidian';
import {drawingCloser, type DrawingView} from './drawing-save';
import {check} from './property';

const flags = fc.array(fc.boolean(), {minLength: 1, maxLength: 6});
const success = fc.constantFrom(
  'persisted',
  'unchanged',
  'window-migration-persisted',
);

function setup(image = 'image') {
  const file = {
    path: 'Boards/Sketch.excalidraw.md',
    basename: 'Sketch.excalidraw',
  } as TFile;
  const scene = {
    elements: [{id: 'stroke'}],
    files: {pic: {dataURL: image}},
    appState: {viewBackgroundColor: '#ffffff'},
  };
  const log: string[] = [];
  const copies: string[] = [];
  const vault = {
    getAbstractFileByPath: (): TFile | null => file,
    async create(path: string, data: string) {
      log.push('copy');
      copies.push(data);
      return {path} as TFile;
    },
  };
  const view: DrawingView = {
    getScene: () => {
      log.push('snapshot');
      return scene;
    },
    async saveWithOutcome() {
      log.push('save');
      return {status: 'failed'};
    },
  };
  const close = drawingCloser(view, vault, file, () => log.push('detach'));
  return {file, scene, view, vault, log, copies, close};
}

void test('host failures always reject with Errors and preserve string messages', () =>
  check(
    fc.asyncProperty(fc.string(), fc.jsonValue(), async (message, reason) => {
      const {view, vault, file, close} = setup();
      view.saveWithOutcome = async () => {
        AbortSignal.abort(message).throwIfAborted();
        return {status: 'failed'};
      };
      await assert.rejects(close(), {name: 'Error', message});
      view.saveWithOutcome = async () => ({status: 'persisted'});
      const detach = drawingCloser(view, vault, file, () => {
        AbortSignal.abort(reason).throwIfAborted();
      });
      await assert.rejects(detach(), Error);
    }),
  ));

void test('manual failures and missing snapshots leave the editor open for retry', () =>
  check(
    fc.asyncProperty(
      flags,
      success,
      fc.boolean(),
      async (attempts, status, legacy) => {
        const {close, view, log} = setup();
        await assert.rejects(close());
        delete view.getScene;
        for (const force of attempts) await assert.rejects(close(force));
        const saves = Array<string>(attempts.length + 1).fill('save');
        assert.deepEqual(log, saves);
        if (legacy) {
          delete view.saveWithOutcome;
          view.save = async () => {};
        } else {
          view.saveWithOutcome = async () => ({status});
        }
        assert.equal(await close(attempts[0]), undefined);
        assert.deepEqual(log, [...saves, 'detach']);
      },
    ),
  ));

void test('concurrent and reentrant closes share one save and never read a detached scene', () =>
  check(
    fc.asyncProperty(
      flags,
      success,
      fc.boolean(),
      async (calls, status, forced) => {
        const {close, scene, view, log} = setup();
        const joined: ReturnType<typeof close>[] = [];
        view.getScene = () => {
          log.push('snapshot');
          if (log.length <= 2) joined.push(close(true));
          return scene;
        };
        view.saveWithOutcome = async () => {
          log.push('save');
          if (log.length <= 2) joined.push(close(true));
          return {status};
        };
        const first = close(forced);
        for (const force of calls) joined.push(close(force));
        await first;
        joined.push(close(true));
        for (const promise of joined) assert.equal(promise, first);
        const operations = forced ? ['snapshot', 'save'] : ['save', 'snapshot'];
        assert.deepEqual(log, [...operations, 'detach']);
      },
    ),
  ));

void test('forced joins freeze strokes and images once, even across failed recovery writes', () =>
  check(
    fc.asyncProperty(
      fc.string(),
      fc.boolean(),
      flags,
      fc.boolean(),
      async (image, legacy, retries, join) => {
        const {close, scene, vault, view, log, copies} = setup(image);
        const expected = structuredClone(scene);
        if (legacy) {
          delete view.getScene;
          delete view.saveWithOutcome;
          view.excalidrawAPI = {
            getSceneElements: () => {
              log.push('snapshot');
              return scene.elements;
            },
            getFiles: () => scene.files,
          };
          view.save = async () => {
            log.push('save');
            throw new Error('offline');
          };
        }
        const create = vault.create.bind(vault);
        vault.create = async () => {
          throw new Error('disk full');
        };
        const first = close(!join);
        assert.equal(close(true), first);
        scene.elements.length = 0;
        scene.files.pic.dataURL += '!';
        await assert.rejects(first, /disk full/);
        for (const force of retries)
          await assert.rejects(close(force), /disk full/);
        const operations = join ? ['save', 'snapshot'] : ['snapshot', 'save'];
        assert.deepEqual(log, operations);
        vault.create = create;
        const path = await close(true);
        assert.match(
          path!,
          /^Boards\/Sketch - recovery [a-f0-9-]+\.excalidraw$/,
        );
        assert.equal(await close(true), path);
        assert.deepEqual(log, [...operations, 'copy', 'detach']);
        assert.deepEqual(JSON.parse(copies[0]), {
          type: 'excalidraw',
          version: 2,
          source: 'Canvas Pro',
          ...expected,
          appState: legacy ? {} : expected.appState,
        });
      },
    ),
  ));

void test('a late save success cannot discard a drawing deleted or replaced during the write', () =>
  check(
    fc.asyncProperty(
      success,
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      async (status, legacy, missing, forced) => {
        const {close, file, vault, view, log, copies, scene} = setup();
        let finish!: () => void;
        const saving = new Promise<void>(resolve => {
          finish = resolve;
        });
        const write = () => {
          log.push('save');
          return saving;
        };
        if (legacy) {
          delete view.saveWithOutcome;
          view.save = write;
        } else {
          view.saveWithOutcome = async () => {
            await write();
            return {status};
          };
        }
        const click = close();
        assert.deepEqual(log, ['save']);
        vault.getAbstractFileByPath = () => (missing ? null : {...file});
        if (forced) assert.equal(close(true), click);
        finish();
        if (!forced) {
          await assert.rejects(click);
          assert.deepEqual(log, ['save']);
          return;
        }
        assert.ok(await click);
        assert.deepEqual(log, ['save', 'snapshot', 'copy', 'detach']);
        assert.deepEqual(
          (JSON.parse(copies[0]) as {elements: unknown}).elements,
          scene.elements,
        );
      },
    ),
  ));

void test('deleted or replaced originals cannot be saved, even on an immediate forced join', () =>
  check(
    fc.asyncProperty(
      fc.boolean(),
      fc.constantFrom('画', '🐈', 'a'),
      fc.integer({min: 1, max: 210}),
      async (missing, glyph, length) => {
        const {file, vault, log, close} = setup();
        file.basename = glyph.repeat(length);
        vault.getAbstractFileByPath = () => (missing ? null : {...file});
        await assert.rejects(close());
        const click = close();
        assert.equal(close(true), click);
        const path = await click;
        assert.ok(path);
        const parts = path.split('/');
        assert.equal(parts.length, missing ? 1 : 2);
        assert.ok(Buffer.byteLength(parts.at(-1)!) < 255);
        assert.deepEqual(log, ['snapshot', 'copy', 'detach']);
      },
    ),
  ));
