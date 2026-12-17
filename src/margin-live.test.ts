import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {App} from 'obsidian';
import {marginLive} from './margin-live';

function fixture() {
  let value = '';
  const calls: string[] = [];
  const container = {
    querySelector: () => ({
      setAttribute: (_: string, label: string) => calls.push(label),
    }),
    focus: () => calls.push('reader focus'),
  } as unknown as HTMLElement;
  class Embed {
    text = '';
    editor = {
      getValue: () => value,
      focus: () => calls.push('editor focus'),
    };
    editMode = {
      sourceMode: true,
      toggleSource() {
        this.sourceMode = false;
        calls.push('live preview');
      },
    };
    constructor(_app: App, _el: HTMLElement, file: null) {
      assert.equal(file, null);
    }
    load() {
      calls.push('load');
    }
    unload() {
      calls.push('unload');
    }
    set(text: string) {
      calls.push('render: ' + text);
    }
    save() {
      assert.fail('margin edits may not initiate native file writes');
    }
    showEditor() {
      value = this.text.replace(/\r\n/g, '\n');
      this.save();
    }
    showPreview() {}
    destroyEditor() {}
  }
  class FileCard extends Embed {
    constructor() {
      super({} as App, container, null);
      calls.push('card');
    }
    getFoldInfo() {}
    loadFile() {
      assert.fail('a margin note is not a linked file');
    }
  }
  const child = new FileCard();
  return {
    calls,
    child,
    container,
    Embed,
    open: (text: string, locked = false) =>
      marginLive({} as App, child, container, text, locked, 'Margin note'),
    type: (text: string) => {
      value = text;
    },
  };
}

void test('margin Live Preview owns a separate draft and preserves untouched source', () => {
  const f = fixture();
  const text = '**one**\r\n[[next]]';
  const editor = f.open(text);
  assert.ok(editor);
  assert.equal(editor.read(), text);
  assert.equal(f.child.editMode.sourceMode, true);
  editor.focus();
  f.type('==two==\n\n1. item');
  assert.equal(editor.read(), '==two==\n\n1. item');
  editor.destroy();
  assert.deepEqual(f.calls, [
    'card',
    'load',
    'live preview',
    'Margin note',
    'editor focus',
    'unload',
  ]);
});

void test('locked canvas renders Markdown without opening an editor', () => {
  const f = fixture();
  const reader = f.open('**read only**', true);
  assert.ok(reader);
  reader.focus();
  assert.equal(reader.read(), '**read only**');
  reader.destroy();
  assert.deepEqual(f.calls, [
    'card',
    'load',
    'render: **read only**',
    'reader focus',
    'unload',
  ]);
});

void test('unsupported hosts, file subclasses and incomplete editors fall back safely', () => {
  const f = fixture();
  for (const child of [null, {}, Object.create(null), Object.create(f.child)])
    assert.equal(
      marginLive({} as App, child, f.container, 'draft', false, ''),
      undefined,
    );
  assert.deepEqual(f.calls, ['card']);
  f.Embed.prototype.showEditor = () => {};
  assert.equal(f.open('draft'), undefined);
  assert.equal(f.calls.at(-1), 'unload');
  f.Embed.prototype.showEditor = () => {
    throw new Error('host changed');
  };
  assert.throws(() => f.open('draft'), /host changed/);
  assert.deepEqual(f.calls.slice(-2), ['load', 'unload']);
});
