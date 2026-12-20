import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as next} from 'node:timers/promises';
import fc from 'fast-check';
import {check} from './property';
import {PreviewFiles} from './nested-preview-files';

void test('20 entrances share 100 reads and only the 20 matching pins update', async () => {
  const reads: string[] = [];
  const paints: string[] = [];
  const files = new PreviewFiles(path => {
    reads.push(path);
    return Promise.resolve(path);
  });
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 100; j++) {
      const path = j + '.md';
      files.watch(path, false, value => paints.push(value!));
    }
  }
  await next();
  assert.equal(reads.length, 100);
  assert.equal(paints.length, 2000);
  reads.length = paints.length = 0;
  files.invalidate('8.md');
  await next();
  files.invalidate('8.md', true);
  files.invalidate('unrelated.md');
  await next();
  assert.deepEqual(reads, ['8.md']);
  assert.deepEqual(paints, Array(20).fill('8.md'));
});

void test('a late read cannot overwrite a newer change or a detached pin', async () => {
  const reads: ((value: string) => void)[] = [];
  const paints: string[] = [];
  const files = new PreviewFiles<string>(
    () => new Promise(resolve => reads.push(resolve)),
  );
  const stop = files.watch('a', true, value => paints.push('section ' + value));
  const stopBody = files.watch('a', false, value =>
    paints.push('body ' + value),
  );
  await next();
  files.invalidate('a');
  files.invalidate('a');
  files.invalidate('a', true);
  await next();
  files.invalidate('a', true);
  await next();
  assert.equal(reads.length, 2);
  reads[1]('new');
  await next();
  reads[0]('old');
  await next();
  assert.deepEqual(paints, ['section new', 'body new']);
  files.invalidate('a', true);
  await next();
  reads[2]('indexed');
  await next();
  assert.deepEqual(paints, ['section new', 'body new', 'section indexed']);
  files.invalidate('a');
  await next();
  stop();
  stopBody();
  reads[3]('detached');
  files.invalidate('a');
  await next();
  assert.equal(reads.length, 4);
  assert.equal(paints.length, 3);
});

void test('only the latest file revision reaches remaining pins after a render invalidates the file', () =>
  check(
    fc.asyncProperty(
      fc.array(fc.boolean(), {minLength: 1}),
      fc.array(fc.boolean(), {minLength: 1}),
      async (sections, updates) => {
        let revision = 0;
        const files = new PreviewFiles(() => Promise.resolve(++revision));
        files.watch('a', true, value => {
          if (value !== 1) return;
          files.invalidate('a');
          for (const metadata of updates) files.invalidate('a', metadata);
        });
        const paints = sections.map(indexed => {
          const values: number[] = [];
          files.watch('a', indexed, value => values.push(value!));
          return values;
        });
        await next();
        assert.equal(revision, 2);
        for (const values of paints) assert.deepEqual(values, [2]);

        for (const metadata of updates) files.invalidate('a', metadata);
        await next();
        const content = updates.includes(false);
        for (const [i, values] of paints.entries())
          assert.deepEqual(values, content || sections[i] ? [2, 3] : [2]);
      },
    ),
  ));

void test('a burst of file edits in any completion order cannot repaint detached or obsolete rows', () =>
  check(
    fc.asyncProperty(
      fc.array(fc.integer(), {minLength: 2, maxLength: 12}),
      fc.array(fc.boolean(), {minLength: 1, maxLength: 10}),
      async (order, keep) => {
        const resolve: Array<(v: number) => void> = [];
        const files = new PreviewFiles<number>(
          () => new Promise(done => resolve.push(done)),
        );
        const paints = keep.map(() => [] as number[]);
        const stop = paints.map(values =>
          files.watch('a', false, value => values.push(value!)),
        );
        await Promise.resolve();
        for (let i = 1; i < order.length; i++) {
          files.invalidate('a');
          files.invalidate('a');
          await Promise.resolve();
        }
        assert.equal(resolve.length, order.length);
        keep.forEach((live, i) => {
          if (!live) stop[i]();
        });
        const indices = order
          .map((_, i) => i)
          .sort((a, b) => order[a] - order[b]);
        for (const index of indices) {
          resolve[index](index);
          await Promise.resolve();
        }
        assert.deepEqual(
          paints,
          keep.map(live => (live ? [order.length - 1] : [])),
        );
      },
    ),
  ));
