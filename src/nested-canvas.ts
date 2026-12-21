import {recallSource} from './recall-source';
import {rehome} from './card-links';
import {watchChildDrop} from './child-drop';
import {appendCards} from './child-transfer';
import {FuzzySuggestModal, Menu, Modal, Notice, TFile} from 'obsidian';
import type {App, View} from 'obsidian';
import type {CanvasData, CanvasFileData} from 'obsidian/canvas';
import {label} from './language';
import {attempt, Cleanup} from './lifecycle';
import {
  entryFor,
  nestedHost,
  pinSelection,
  selected,
  unpinCard,
  writable,
} from './nested-board';
import type {NestedBoard, NativeCard} from './nested-board';
import {
  checkParentSource,
  childPath,
  createCheckedCanvas,
  replaceParent,
  sameData,
} from './nested-data';
import {parentHistory} from './parent-history';
import {extractPlan} from './nested-extract';
import {NestedPreview} from './nested-preview';
import type {NestedNavigation} from './nested-navigation';
import {toolButton} from './tool-button';

export function nestedCommands() {
  return {
    create: label('创建子画布', 'Create child canvas'),
    link: label('关联已有画布', 'Link existing canvas'),
    pin: label('切换选中节点的预览固定状态', 'Toggle pin to preview'),
    extract: label('提取选区为子画布', 'Extract selection to canvas'),
    open: label('打开选中的子画布', 'Open selected child canvas'),
    back: label('返回上一个画布', 'Back to previous canvas'),
  };
}
type Action = keyof ReturnType<typeof nestedCommands>;

function pinTitle(pin: boolean) {
  return pin
    ? label('固定到预览', 'Pin to preview')
    : label('取消预览固定', 'Unpin from preview');
}

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

class ChooseCanvas extends FuzzySuggestModal<TFile> {
  private allCanvases?: TFile[];

  constructor(
    app: App,
    private source: TFile,
    private pick: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(
      label(
        '输入名称或路径搜索全部画布',
        'Type to search all canvases by name or path',
      ),
    );
    this.emptyStateText = label('没有匹配的画布', 'No matching canvases');
    this.setInstructions([
      {command: '/', purpose: label('列出全部画布', 'Show all canvases')},
    ]);
  }

  // A new modal owns one search. Opening it needs only nearby files.
  getSuggestions(query: string) {
    const search = query.trim();
    if (search)
      this.allCanvases ??= this.app.vault
        .getFiles()
        .filter(file => this.accepts(file));
    return super.getSuggestions(search === '/' ? '' : query);
  }

  private accepts(file: TFile) {
    return file.extension === 'canvas' && file.path !== this.source.path;
  }

  getItems() {
    if (this.allCanvases) return this.allCanvases;
    const nearby = new Set<TFile>();
    for (const path of this.app.workspace.getLastOpenFiles()) {
      if (!path.endsWith('.canvas')) continue;
      const file = this.app.vault.getFileByPath(path);
      if (file && this.accepts(file)) nearby.add(file);
    }
    for (const file of this.source.parent?.children ?? [])
      if (file instanceof TFile && this.accepts(file)) nearby.add(file);
    return [...nearby];
  }

  getItemText(file: TFile) {
    return file.path;
  }
  onChooseItem(file: TFile) {
    this.pick(file);
  }
}

function nameDialog(
  app: App,
  file: TFile,
  submit: (path: string) => void,
  plan?: ReturnType<typeof extractPlan>,
) {
  const modal = new Modal(app);
  modal.setTitle(plan ? nestedCommands().extract : nestedCommands().create);
  const form = modal.contentEl.createEl('form', {
    cls: 'canvas-lod-child-form',
  });
  if (plan) {
    const {child, crossing} = plan;
    form.createEl('p', {
      text: label(
        `将移动 ${child.nodes.length} 个节点和 ${child.edges.length} 条内部连线。${crossing} 条跨界连线留在当前画布，选中端改接新入口。撤销只恢复当前画布，子文件会保留。`,
        `Move ${count(child.nodes.length, 'node')} and ${count(child.edges.length, 'internal edge')}. ${count(crossing, 'crossing edge')} will stay here and connect to the new entry. Undo restores this canvas and keeps the child file.`,
      ),
    });
  }
  const input = form.createEl('input', {
    attr: {
      type: 'text',
      placeholder: label('子画布名称', 'Child canvas name'),
      'aria-label': label('名称', 'Name'),
      required: '',
      autocomplete: 'off',
    },
  });
  const hint = form.createDiv({
    cls: 'setting-item-description',
    attr: {'aria-live': 'polite'},
  });
  const controls = form.createDiv({cls: 'modal-button-container'});
  controls.createEl('button', {
    text: label('取消', 'Cancel'),
    attr: {type: 'button'},
  }).onclick = () => modal.close();
  const save = controls.createEl('button', {
    cls: 'mod-cta',
    text: plan ? label('确认提取', 'Extract') : label('创建', 'Create'),
    attr: {type: 'submit'},
  });
  const validate = () => {
    const path = childPath(file.path, input.value);
    const duplicate =
      path &&
      file.parent?.children.some(
        child => child.path.toLowerCase() === path.toLowerCase(),
      );
    save.disabled = !path || !!duplicate;
    hint.setText(
      duplicate
        ? label(
            '文件已存在，请换一个名称。',
            'File already exists. Choose another name.',
          )
        : (path ??
            label(
              '请输入有效文件名，新文件将保存在当前画布旁。',
              'Enter a valid name to create a file beside this canvas.',
            )),
    );
    return save.disabled ? undefined : path;
  };
  input.oninput = validate;
  form.onsubmit = e => {
    e.preventDefault();
    const path = validate();
    if (path) {
      modal.close();
      submit(path);
    }
  };
  validate();
  modal.open();
  input.focus();
}

function newEntry(c: NestedBoard, path: string): CanvasFileData {
  const {x, y} = c.posCenter();
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new Error('Missing canvas center');
  return {
    id: crypto.randomUUID().replace(/-/g, '').slice(0, 16),
    type: 'file',
    file: path,
    x: Math.round(x - 195),
    y: Math.round(y - 140),
    width: 390,
    height: 280,
    canvasLodChild: true,
  };
}

export function installNested(
  app: App,
  view: View,
  canvas: unknown,
  nav: NestedNavigation,
  refreshTools: () => void,
) {
  return nestedHost(canvas, view)
    ? new NestedCanvas(app, canvas, nav, refreshTools)
    : null;
}

class NestedCanvas {
  private readonly cleanup = new Cleanup();
  readonly preview: NestedPreview;
  private closed = false;
  private busy = false;

  constructor(
    private app: App,
    private c: NestedBoard,
    private nav: NestedNavigation,
    private refreshTools: () => void,
  ) {
    try {
      this.preview = new NestedPreview(app, c, {
        unpin: card => this.changePins(card),
        open: (_, file) => void nav.open(c.view, file),
        relink: card => this.execute(() => this.link(card)),
        remove: card => this.execute(() => this.remove(card)),
      });
      this.cleanup.add(() => this.preview.destroy());
      this.cleanup.add(() => nav.detach(c.view));
      this.sync();
      const stop = attempt('child drag', () =>
        watchChildDrop(
          c,
          () => this.preview.hasVisibleEntries,
          card => this.execute(() => this.moveInto(card)),
        ),
      );
      if (stop) this.cleanup.add(stop);
      if (c.cardMenuEl?.createEl)
        toolButton(
          c.cardMenuEl,
          this.cleanup,
          'nested-tool',
          'panels-top-left',
          label('子画布', 'Child canvases'),
          event => {
            const menu = new Menu();
            this.menu(menu, true);
            menu.showAtMouseEvent(event);
          },
        );
    } catch (error) {
      this.cleanup.dispose();
      throw error;
    }
  }

  sync() {
    this.preview.sync();
    this.nav.sync(this.c.view, this.c.wrapperEl);
  }

  pinTool() {
    const selection = pinSelection(this.c);
    if (!selection) return;
    return {
      pressed: !selection.pin,
      title: pinTitle(selection.pin),
      run: () => this.changePins(),
    };
  }

  private changePins(card?: NativeCard) {
    this.execute(() => {
      const change = card ? unpinCard(this.c, card) : pinSelection(this.c);
      if (!change) return;
      change.run();
      this.preview.refresh(change);
      this.refreshTools();
    });
  }

  private execute(run: () => Promise<void> | void) {
    if (this.closed || this.busy) return;
    const fail = (error: unknown) => {
      console.warn('[canvas-lod] Nested canvas', error);
      new Notice(
        label(
          '操作未完成。请检查文件、选区和画布锁定状态。',
          'Action failed. Check the file, selection and canvas lock.',
        ),
      );
    };
    try {
      this.busy = true;
      void Promise.resolve(run())
        .catch(fail)
        .finally(() => {
          this.busy = false;
        });
    } catch (error) {
      this.busy = false;
      fail(error);
    }
  }

  action(id: Action): (() => void) | undefined {
    const {c, nav} = this;
    if (this.closed || this.busy || !c.view.file) return;
    if (id === 'back')
      return nav.canBack(c.view) ? () => void nav.back(c.view) : undefined;
    if (id === 'open') {
      const node = c.selection.size === 1 ? [...c.selection][0] : undefined;
      const entry = node && c.nodes.get(node.id) === node && entryFor(node);
      if (!entry) return;
      const file = this.app.vault.getAbstractFileByPath(entry.file);
      if (file instanceof TFile) return () => void nav.open(c.view, file);
      return;
    }
    if (!writable(c)) return;
    if (id === 'pin') return this.pinTool()?.run;
    if (typeof c.posCenter !== 'function') return;
    if (
      id === 'extract' &&
      (!selected(c).length || typeof c.view.save !== 'function')
    )
      return;
    return () =>
      this.execute(() =>
        id === 'link' ? this.link() : this.create(id === 'extract'),
      );
  }

  menu(menu: Menu, toolbar: boolean, unchanged = () => true) {
    const commands = nestedCommands();
    const icons = {
      create: 'file-plus',
      link: 'link',
      extract: 'folder-output',
      pin: 'pin',
      open: 'arrow-up-right',
      back: 'arrow-left',
    };
    for (const id of Object.keys(commands) as Action[]) {
      if (!toolbar && (id === 'link' || id === 'create' || id === 'back'))
        continue;
      const run = this.action(id);
      if (!run) continue;
      const pin = id === 'pin' ? pinSelection(this.c)?.pin : undefined;
      const title = pin === undefined ? commands[id] : pinTitle(pin);
      const file = this.c.view.file;
      menu.addItem(item =>
        item
          .setTitle(title)
          .setIcon(pin === false ? 'pin-off' : icons[id])
          .onClick(() => {
            if (!this.closed && this.c.view.file === file && unchanged()) run();
          }),
      );
    }
  }

  private ready(file: TFile) {
    const {c} = this;
    return (
      !this.closed &&
      c.view.leaf.view === c.view &&
      c.view.file === file &&
      this.app.vault.getAbstractFileByPath(file.path) === file &&
      writable(c)
    );
  }

  private safeToReplace(file: TFile) {
    if (!this.ready(file) || typeof this.c.view.save !== 'function')
      return false;
    for (const node of this.c.nodes.values()) if (node.isEditing) return false;
    return !this.app.workspace
      .getLeavesOfType('canvas')
      .some(
        leaf =>
          leaf.view !== this.c.view &&
          (leaf.view as NestedBoard['view']).file === file,
      );
  }

  private link(card?: NativeCard) {
    const {app, c} = this;
    const parent = c.view.file;
    if (!parent || !this.ready(parent)) return;
    const original = card && entryFor(card);
    new ChooseCanvas(app, parent, file =>
      this.execute(() => {
        if (
          !this.ready(parent) ||
          file.extension !== 'canvas' ||
          file.path === parent.path ||
          app.vault.getAbstractFileByPath(file.path) !== file
        )
          throw new Error('File changed');
        if (!card) return this.insert(newEntry(c, file.path));
        if (
          !original ||
          c.nodes.get(card.id) !== card ||
          entryFor(card)?.file !== original.file
        )
          throw new Error('Entry changed');
        c.requestPushHistory.run();
        card.setData({...card.getData(), file: file.path});
        c.requestSave();
        c.requestPushHistory.run();
        this.preview.refresh({nodes: [card]});
      }),
    ).open();
  }

  private remove(card: NativeCard) {
    const {c} = this;
    const file = c.view.file;
    const data = entryFor(card);
    if (!file || !data || !this.safeToReplace(file))
      throw new Error('Entry unavailable');
    const before = structuredClone(c.getData());
    const nodes = before.nodes.filter(n => n.id !== card.id);
    const edges = before.edges.filter(
      e => e.fromNode !== card.id && e.toNode !== card.id,
    );
    const attached = before.edges.length - edges.length;
    const modal = new Modal(this.app);
    modal.setTitle(label('移除入口', 'Remove entry'));
    modal.contentEl.createEl('p', {
      text: label(
        `将移除「${data.file}」的入口及相连的 ${attached} 条线。不会删除子文件。`,
        `Remove the entry for ${data.file} and ${count(attached, 'attached edge')}? The child file will be kept.`,
      ),
    });
    const buttons = modal.contentEl.createDiv({
      cls: 'modal-button-container',
    });
    buttons.createEl('button', {text: label('取消', 'Cancel')}).onclick = () =>
      modal.close();
    buttons.createEl('button', {
      text: label('移除', 'Remove'),
      cls: 'mod-warning',
    }).onclick = () => {
      modal.close();
      this.execute(async () => {
        await this.commit(file, before, {...before, nodes, edges});
      });
    };
    modal.open();
  }

  private insert(entry: CanvasFileData) {
    const {c} = this;
    if (c.nodes.has(entry.id)) throw new Error('Duplicate ID');
    c.requestPushHistory.run();
    c.importData({nodes: [entry], edges: []}, false);
    const node = c.nodes.get(entry.id);
    if (!node || entryFor(node)?.file !== entry.file)
      throw new Error('Entry missing');
    c.requestSave();
    c.requestPushHistory.run();
    this.preview.refresh({nodes: [entry]});
    c.selectOnly?.(node);
  }

  private create(extract: boolean) {
    const {c, app} = this;
    const file = c.view.file;
    if (!file || !this.ready(file)) return;
    if (extract && !this.safeToReplace(file)) {
      new Notice(
        label(
          '请先结束编辑，并关闭当前画布的其他分栏。',
          'Finish editing and close other views of this canvas first.',
        ),
      );
      return;
    }
    const source = file.path;
    const before = extract ? structuredClone(c.getData()) : undefined;
    const ids = () => new Set(selected(c, true).map(n => n.id));
    const selection = before ? ids() : new Set<string>();
    const entry = newEntry(c, source + '.canvas');
    const plan =
      before &&
      extractPlan(
        before,
        selection,
        entry,
        source,
        false,
        recallSource(app, source),
      );
    const current = () => {
      if (!this.ready(file) || file.path !== source) return false;
      if (!before) return true;
      const now = ids();
      return (
        this.safeToReplace(file) &&
        now.size === selection.size &&
        [...selection].every(id => now.has(id))
      );
    };
    nameDialog(
      app,
      file,
      path =>
        this.execute(async () => {
          if (!current()) throw new Error('Source changed');
          entry.file = path;
          const data = JSON.stringify(
            plan?.child ?? {nodes: [], edges: []},
            null,
            '\t',
          );
          try {
            if (plan && before) {
              const portal = plan.parent.nodes.find(n => n.id === entry.id);
              if (!portal || portal.type !== 'file')
                throw new Error('Missing entry');
              portal.file = path;
              const committed = await this.commit(file, before, plan.parent, {
                entry,
                path,
                data,
                current,
              });
              if (committed) rehome(app, path, plan.child.nodes, source);
            } else {
              await createCheckedCanvas(app.vault, path, data);
              if (!current()) throw new Error('Source changed');
              this.insert(entry);
            }
          } catch (error) {
            console.warn('[canvas-lod] Child canvas creation', error);
            new Notice(
              label(
                '操作未完成。重试前请核对母画布和子文件 ',
                'Could not confirm the edit. Check the parent canvas and ',
              ) + path,
              10000,
            );
          }
        }),
      plan,
    );
  }

  private async moveInto(card: NativeCard) {
    const {c, app} = this;
    const source = c.view.file;
    const entry = entryFor(card);
    if (!source || !entry || !this.safeToReplace(source))
      throw Error('Unavailable source');
    const path = entry.file;
    const child = app.vault.getFileByPath(path);
    if (
      !child ||
      child === source ||
      child.extension.toLowerCase() !== 'canvas'
    )
      throw Error('Invalid destination');
    const sourcePath = source.path;
    const moving = selected(c, true);
    if (!moving.length || moving.some(node => node === card || entryFor(node)))
      throw Error('Cannot move entrances');
    const ids = new Set(moving.map(node => node.id));
    const current = () => {
      if (
        !this.ready(source) ||
        source.path !== sourcePath ||
        child.path !== path ||
        app.vault.getAbstractFileByPath(path) !== child ||
        c.nodes.get(card.id) !== card ||
        entryFor(card)?.file !== path
      )
        return false;
      const active = selected(c, true);
      return (
        active.length === moving.length &&
        active.every(n => ids.has(n.id) && c.nodes.get(n.id) === n)
      );
    };
    // An open child could write a pending edit back over the transferred data.
    const open = () =>
      app.workspace
        .getLeavesOfType('canvas')
        .some(leaf => (leaf.view as NestedBoard['view']).file === child);
    if (open()) {
      new Notice(
        label(
          '请先关闭目标子画布的标签页，再拖入卡片。',
          'Close the destination canvas tab before moving cards into it.',
        ),
      );
      return;
    }
    c.requestPushHistory.run();
    if (!current()) throw Error('Selection changed');
    const before = structuredClone(c.getData());
    const plan = extractPlan(
      before,
      ids,
      entry,
      sourcePath,
      true,
      recallSource(app, sourcePath),
    );
    const original = await app.vault.read(child);
    const data = appendCards(original, plan.child);
    let written = false;
    const verify = async () => {
      if (
        (await app.vault.read(child)) !== data ||
        child.path !== path ||
        app.vault.getAbstractFileByPath(path) !== child
      )
        throw Error('Child changed');
    };
    try {
      const committed = await this.commit(source, before, plan.parent, {
        entry,
        path,
        data,
        current,
        write: async () => {
          await app.vault.process(child, raw => {
            if (raw !== original || open() || !current())
              throw Error('Destination changed');
            return data;
          });
          written = true;
          await verify();
          return verify;
        },
      });
      if (!committed) return;
      rehome(app, path, plan.child.nodes, sourcePath);
      new Notice(label('已移入 ', 'Moved to ') + child.basename);
    } catch (error) {
      // Only undo the child append if the parent still contains every original.
      // Leave both copies intact when another writer has changed either graph.
      if (written) {
        try {
          if (
            !this.ready(source) ||
            !sameData(c.getData(), before) ||
            !sameData(JSON.parse(await app.vault.read(source)), before)
          )
            throw Error('Check parent');
          await app.vault.process(child, raw => {
            if (
              raw !== data ||
              child.path !== path ||
              open() ||
              !this.ready(source) ||
              !sameData(c.getData(), before)
            )
              throw Error('Check both files');
            return original;
          });
        } catch {
          new Notice(
            label(
              '请核对母画布与子画布，未自动删除任何副本。',
              'Check both canvases. No copies were automatically removed.',
            ),
            10000,
          );
        }
      }
      throw error;
    }
  }

  private async commit(
    file: TFile,
    before: CanvasData,
    after: CanvasData,
    child?: {
      entry: CanvasFileData;
      path: string;
      data: string;
      current(): boolean;
      write?(): Promise<() => Promise<void>>;
    },
  ) {
    const {c, app} = this;
    const {
      path,
      stat: {mtime, size},
    } = file;
    const disk = await app.vault.read(file);
    try {
      checkParentSource(disk, c.view.data, before, c.data);
    } catch (error) {
      console.warn('[canvas-lod] Unsafe parent canvas', error);
      new Notice(
        label(
          '母画布有外部变更或未能完整载入。已停止写入，请先检查原文件。',
          'The parent canvas changed externally or did not load completely. No changes were written. Check the original file.',
        ),
        10000,
      );
      return false;
    }
    let verifyChild: (() => Promise<void>) | undefined;
    if (child) {
      if (!child.current() || !sameData(c.getData(), before))
        throw new Error('Source changed');
      verifyChild = child.write
        ? await child.write()
        : await createCheckedCanvas(app.vault, child.path, child.data);
      if (!child.current()) throw new Error('Source changed');
    }
    if (
      file.path !== path ||
      file.stat.mtime !== mtime ||
      file.stat.size !== size
    )
      throw new Error('Parent changed');
    const saveParent = parentHistory(c);
    await replaceParent(
      {
        current: () => file.path === path && this.safeToReplace(file),
        read: () => c.getData(),
        begin: () => c.requestPushHistory.run(),
        replace: data => c.importData(data, true),
        save: async restoring => {
          saveParent(restoring);
          await c.view.save();
          const saved = await app.vault.read(file);
          if (
            file.path !== path ||
            app.vault.getAbstractFileByPath(path) !== file
          )
            throw new Error('Parent replaced');
          return JSON.parse(saved) as CanvasData;
        },
        verifyChild,
        recover: snapshot => this.recover(path, snapshot),
        mayRestore: async written => {
          const latest = await app.vault.read(file);
          return latest === disk || sameData(JSON.parse(latest), written);
        },
      },
      before,
      after,
    );
    if (this.ready(file))
      this.preview.refresh({nodes: child ? [child.entry] : []}, true);
    return true;
  }

  // A competing edit or another failed import makes in-place recovery unsafe.
  // Keep the full pre-edit graph separately, including any unsaved changes.
  private async recover(source: string, snapshot: CanvasData) {
    const {vault} = this.app;
    try {
      const parent = source.slice(0, source.lastIndexOf('/') + 1);
      const folder =
        parent && vault.getAbstractFileByPath(parent.slice(0, -1))
          ? parent
          : '';
      const path =
        folder + 'Canvas Pro - recovery ' + crypto.randomUUID() + '.canvas';
      await createCheckedCanvas(
        vault,
        path,
        JSON.stringify(snapshot, null, '\t'),
      );
      new Notice(
        label(
          '未能安全还原母画布。原始内容已另存到 ',
          'Could not safely restore the parent. Original saved separately in ',
        ) + path,
        15000,
      );
    } catch (error) {
      console.warn('[canvas-lod] Canvas recovery', error);
      new Notice(
        label(
          '无法确认恢复副本。请暂停编辑，检查磁盘文件和备份。',
          'Could not verify a recovery copy. Pause editing and check the file and backups.',
        ),
        15000,
      );
    }
  }

  destroy() {
    this.closed = true;
    this.cleanup.dispose();
  }
}
