import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {existingChild} from './child-transfer';
import {check} from './property';

const changes = fc.constantFrom(
  'none',
  'replace',
  'rename',
  'remove',
  'modify',
  'disallow',
);

void test('appending and rolling back require the original file and revision at write time', () =>
  check(
    fc.asyncProperty(
      changes,
      fc.constantFrom('before', 'pending'),
      fc.boolean(),
      fc.string(),
      async (change, when, undo, original) => {
        const file = {path: 'child.canvas'};
        let indexed: typeof file | null = file;
        const appended = original + '!';
        const expected = undo ? appended : original;
        const next = undo ? original : appended;
        let content = original;
        let writes = 0;
        let allowed = true;
        function interfere() {
          if (change === 'replace') indexed = {...file};
          if (change === 'rename') file.path = 'other.canvas';
          if (change === 'remove') indexed = null;
          if (change === 'modify') content += ' ';
          if (change === 'disallow') allowed = false;
        }
        let pending = false;
        const target = existingChild(
          {
            getAbstractFileByPath: () => indexed,
            read: async () => content,
            async process(_, apply) {
              // Host storage can resolve by path after a file is replaced.
              await Promise.resolve();
              if (pending) interfere();
              content = apply(content);
              writes++;
              return content;
            },
          },
          file,
          file.path,
        );
        if (undo) {
          await target.replace(original, appended, () => true);
          await target.verify(appended);
          writes = 0;
        }
        if (when === 'before') interfere();
        else pending = true;
        const edit = target.replace(expected, next, () => allowed);
        if (change === 'none') {
          await edit;
          assert.equal(writes, 1);
          assert.equal(content, next);
        } else {
          await assert.rejects(edit, /Destination changed/);
          assert.equal(writes, 0);
          assert.equal(
            content,
            change === 'modify' ? expected + ' ' : expected,
          );
        }
      },
    ),
  ));

void test('identical text from a new file does not verify a move', async () => {
  const file = {path: 'child.canvas'};
  let indexed = file;
  const target = existingChild(
    {
      getAbstractFileByPath: () => indexed,
      async read() {
        indexed = {...file};
        return 'same';
      },
      process: async () => assert.fail('read only'),
    },
    file,
    file.path,
  );
  await assert.rejects(target.verify('same'), /Child changed/);
});
