import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  Addresses,
  Navigations,
  bindHistory,
  findAddress,
  Pending,
} from './card-addresses';
import {assignIdentity, identity} from './card-link-data';
import {savedCards, excerpt} from './card-embed-data';
import {recallSource, renameSource} from './recall-source';
import {tableLines} from './table-headers';

const node = {
  id: 'n',
  type: 'text' as const,
  x: 0,
  y: 0,
  width: 140,
  height: 160,
  text: 'A',
};
function storage() {
  const values = new Map<string, unknown>();
  const writes: string[] = [];
  const host = {
    loadLocalStorage: (key: string) => values.get(key),
    saveLocalStorage: (key: string, value: unknown) => {
      writes.push(key);
      values.set(key, structuredClone(value));
    },
  };
  return {values, writes, host};
}

void test('undo and redo retain the issued UUID only over a continuous lifetime', () =>
  check(
    fc.property(
      fc.uuid(),
      fc.array(fc.string(), {minLength: 1, maxLength: 24}),
      fc.nat(),
      (id, texts, n) => {
        const entries = texts.map(text => ({nodes: [{...node, text}]}));
        const other = assignIdentity(
          node,
          id.slice(0, 35) + (id.endsWith('1') ? '2' : '1'),
        );
        const before = {nodes: [node]};
        const history = {
          current: 2 + (n % texts.length),
          data: [before, {nodes: []}, ...entries, {nodes: [other]}, before],
        };
        bindHistory(history, assignIdentity(node, id));
        assert.deepEqual(
          entries.map(e => e.nodes[0].text),
          texts,
        );
        for (const entry of entries) assert.equal(identity(entry.nodes[0]), id);
        assert.equal(identity(before.nodes[0]), undefined);
        assert.notEqual(identity(other), id);
      },
    ),
  ));

void test('concurrent copies share one write and reject together, then allow retry', () =>
  check(
    fc.asyncProperty(
      fc.array(fc.boolean(), {minLength: 1, maxLength: 8}),
      fc.integer({min: 2, max: 7}),
      async (failures, n) => {
        const pending = new Pending<object, number>();
        const key = {};
        let writes = 0;
        for (const fail of [...failures, false]) {
          const prior = writes;
          const jobs = Array.from({length: n}, () =>
            pending.run(key, async () => {
              writes++;
              if (fail) throw Error('write');
              return writes;
            }),
          );
          const results = await Promise.allSettled(jobs);
          assert.equal(writes, prior + 1);
          assert.ok(
            results.every(r => r.status === (fail ? 'rejected' : 'fulfilled')),
          );
        }
      },
    ),
  ));

void test('a cold lookup follows nested entrances with cycles once, rejects duplicate owners', () =>
  check(
    fc.asyncProperty(
      fc.uuid(),
      fc.integer({min: 1, max: 12}),
      async (id, depth) => {
        const path = (i: number) => i + '.canvas';
        const files = new Map<string, ReturnType<typeof savedCards>>();
        const visited = new Set<string>();
        const linked = assignIdentity(node, id);
        const entry = (i: number) => ({
          type: 'file',
          canvasLodChild: true,
          file: path(i),
        });
        for (let i = 0; i <= depth; i++)
          files.set(
            path(i),
            savedCards(
              JSON.stringify({
                nodes: i === depth ? [linked] : [entry(i + 1), entry(0)],
              }),
            ),
          );
        const result = await findAddress(
          id,
          ['stale.canvas', path(0)],
          async name => {
            assert.ok(!visited.has(name));
            visited.add(name);
            return files.get(name);
          },
        );
        assert.deepEqual(result, {path: path(depth), node: node.id});
        assert.equal(visited.size, depth + 2);
        files.set('copy.canvas', files.get(path(depth))!);
        await assert.rejects(
          findAddress(id, ['copy.canvas', path(depth)], async p =>
            files.get(p),
          ),
        );
        files.set(
          'duplicate.canvas',
          savedCards(JSON.stringify({nodes: [linked, linked]})),
        );
        await assert.rejects(
          findAddress(id, ['duplicate.canvas'], async p => files.get(p)),
        );
      },
    ),
  ));

void test('legacy migration, batched changes, rename, subscriptions and restart agree', () =>
  check(
    fc.property(
      fc.uuid(),
      fc.array(fc.nat(), {minLength: 1, maxLength: 20}),
      (id, steps) => {
        const {host, values, writes} = storage();
        const other = (id.startsWith('00') ? '01' : '00') + id.slice(2);
        const path = 'old.canvas';
        const legacy = 'canvas-lod:card-links:1';
        values.set(legacy, [
          [id, {path, node: 'n'}],
          [other, {path: 'x.canvas', node: 'x'}],
        ]);
        const book = new Addresses(host, () => assert.fail());
        assert.equal(book.get(id)?.path, path);
        book.flush();
        assert.equal(values.get(legacy), null);
        writes.length = 0;
        let calls = 0;
        const off = book.watch(id, () => calls++);
        book.watch(other, () => assert.fail());
        let expected = 0;
        for (const i of steps) {
          const next = 'F/' + i + '.canvas';
          if (book.get(id)?.path !== next) expected++;
          book.set(id, {path: next, node: 'n'});
        }
        assert.equal(calls, expected);
        off();
        book.rename('F', 'G');
        book.flush();
        assert.equal(calls, expected);
        assert.equal(writes.length, 1);
        const after = new Addresses(host, () => assert.fail());
        assert.deepEqual(after.get(id), {
          path: 'G/' + steps.at(-1) + '.canvas',
          node: 'n',
        });
        assert.equal(after.get(other)?.node, 'x');
      },
    ),
  ));

void test('a renamed canvas keeps the original review source across restarts and path reuse', () =>
  check(
    fc.property(
      fc.uniqueArray(fc.nat(), {minLength: 2, maxLength: 10}),
      ids => {
        const {host} = storage();
        const paths = ids.map(i => 'notes/' + i + '.canvas');
        for (let i = 1; i < paths.length; i++) {
          renameSource(host, paths[i - 1], paths[i]);
          assert.equal(recallSource({...host}, paths[i]), paths[0]);
          assert.notEqual(recallSource({...host}, paths[i - 1]), paths[0]);
        }
      },
    ),
  ));

void test('promoted headings, default tables and fenced examples preserve table coordinates', () =>
  check(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      fc.integer({min: 0, max: 12}),
      (promote, row, column, n) => {
        const lines = [
          '~~~',
          '| code |',
          '| --- |',
          '~~~',
          '',
          '| default |',
          '| --- |',
          '',
          ...Array<string>(n).fill(''),
        ];
        const line = lines.length;
        if (promote) lines.unshift('# Title');
        lines.push('| A | B |', '| --- | --- |', '| X | Y |');
        const data = {
          ...node,
          text: lines.join('\n'),
          canvasLodTableHeaders: [{row, column, line: line + Number(promote)}],
        };
        const result = excerpt(data)!;
        assert.deepEqual(tableLines(result.markdown), [5, line]);
        assert.deepEqual(result.headers, [{row, column, line}]);
      },
    ),
  ));

void test('interleaved navigation cancels only older requests on the same tab', () =>
  check(
    fc.property(
      fc.array(fc.integer({min: 0, max: 6}), {minLength: 1, maxLength: 48}),
      order => {
        const nav = new Navigations();
        const tabs = Array.from({length: 7}, () => ({}));
        const live = order.map(i => nav.start(tabs[i]));
        for (const [t, active] of live.entries())
          assert.equal(active(), order.lastIndexOf(order[t]) === t);
      },
    ),
  ));

void test('a failed migration retains the old addresses until a successful retry', () =>
  check(
    fc.property(fc.uuid(), fc.nat(), (id, n) => {
      const {values, host} = storage();
      const legacy = 'canvas-lod:card-links:1';
      const address = {path: n + '.canvas', node: 'a'};
      values.set(legacy, [[id, address]]);
      let write = false;
      let warned = false;
      const book = new Addresses(
        {
          ...host,
          saveLocalStorage(k, v) {
            if (!write) throw Error('unavailable');
            host.saveLocalStorage(k, v);
          },
        },
        () => {
          warned = true;
        },
      );
      book.flush();
      assert.ok(warned);
      assert.deepEqual(values.get(legacy), [[id, address]]);
      write = true;
      book.flush();
      assert.equal(values.get(legacy), null);
      assert.deepEqual(
        new Addresses(host, () => assert.fail()).get(id),
        address,
      );
    }),
  ));
