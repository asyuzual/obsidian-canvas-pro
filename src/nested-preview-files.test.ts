import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as next} from 'node:timers/promises';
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
