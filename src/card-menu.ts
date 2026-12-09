import {Notice} from 'obsidian';
import type {EventRef, Menu, Plugin} from 'obsidian';
import {label} from './language';
import {canUseCards, copyCards, duplicateCards} from './card-actions';
import type {CardCanvas} from './card-actions';

declare module 'obsidian' {
  interface Workspace {
    on(
      name: 'canvas:node-menu',
      callback: (menu: Menu, node: {canvas: unknown}) => void,
    ): EventRef;
    on(
      name: 'canvas:selection-menu',
      callback: (menu: Menu, canvas: unknown) => void,
    ): EventRef;
  }
}

export function registerCardActions(plugin: Plugin) {
  const workspace = plugin.app.workspace;
  const copy = label('复制卡片', 'Copy card');
  const duplicate = label('创建副本', 'Duplicate');
  function run(canvas: CardCanvas, action: typeof copyCards) {
    try {
      if (action(canvas)) return;
    } catch (error) {
      console.error('[canvas-lod] Card action failed', error);
    }
    new Notice(
      label(
        '卡片操作未完成，请检查选区和画布锁定状态。',
        'Card action failed. Check the selection and canvas lock.',
      ),
    );
  }

  function addItems(menu: Menu, canvas: unknown, single: boolean) {
    if (!canUseCards(canvas)) return;
    const selection = [...canvas.selection];
    const apply = (action: typeof copyCards) => {
      if (
        canvas.selection.size === selection.length &&
        selection.every(n => canvas.selection.has(n))
      )
        run(canvas, action);
    };
    // Desktop Canvas already provides Copy for a multi-selection.
    if (single)
      menu.addItem(item =>
        item
          .setSection('canvas')
          .setTitle(copy)
          .setIcon('copy')
          .onClick(() => apply(copyCards)),
      );
    menu.addItem(item =>
      item
        .setSection(single ? 'canvas' : 'clipboard')
        .setTitle(duplicate)
        .setIcon('files')
        .onClick(() => apply(duplicateCards)),
    );
  }

  plugin.registerEvent(
    workspace.on('canvas:node-menu', (menu, node) =>
      addItems(menu, node.canvas, true),
    ),
  );
  plugin.registerEvent(
    workspace.on('canvas:selection-menu', (menu, canvas) =>
      addItems(menu, canvas, false),
    ),
  );
  for (const [id, name, action] of [
    ['copy-cards', label('复制选中卡片', 'Copy selected cards'), copyCards],
    [
      'duplicate-cards',
      label('为选中卡片创建副本', 'Duplicate selected cards'),
      duplicateCards,
    ],
  ] as const) {
    plugin.addCommand({
      id,
      name,
      checkCallback: checking => {
        const view = workspace.activeLeaf?.view;
        if (view?.getViewType() !== 'canvas') return false;
        const canvas = (view as {canvas?: unknown}).canvas;
        if (!canUseCards(canvas)) return false;
        if (!checking) run(canvas, action);
        return true;
      },
    });
  }
}
