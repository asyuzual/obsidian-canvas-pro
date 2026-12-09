import {Notice} from 'obsidian';
import type {EventRef, Menu, Plugin} from 'obsidian';
import {label} from './language';
import {attempt} from './lifecycle';
import {
  canCopyCards,
  canDuplicateCards,
  copyCards,
  duplicateCards,
} from './card-actions';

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
  const actions = [
    {
      id: 'copy-cards',
      name: label('复制选中卡片', 'Copy selected cards'),
      title: label('复制卡片', 'Copy card'),
      icon: 'copy',
      available: canCopyCards,
      run: copyCards,
    },
    {
      id: 'duplicate-cards',
      name: label('为选中卡片创建副本', 'Duplicate selected cards'),
      title: label('创建副本', 'Duplicate'),
      icon: 'files',
      available: canDuplicateCards,
      run: duplicateCards,
    },
  ] as const;
  type Action = (typeof actions)[number];

  function run(canvas: unknown, action: Action) {
    if (attempt(action.id, () => action.run(canvas))) return;
    new Notice(
      label(
        '卡片操作未完成，请检查选区和画布锁定状态。',
        'Card action failed. Check the selection and canvas lock.',
      ),
    );
  }

  function addItems(menu: Menu, canvas: unknown, single: boolean) {
    for (const action of actions) {
      // Desktop Canvas already provides Copy for a multi-selection.
      if (!single && action.id === 'copy-cards') continue;
      if (!action.available(canvas)) continue;
      const selection = [...canvas.selection];
      attempt(action.id, () =>
        menu.addItem(item => {
          item.setSection?.(single ? 'canvas' : 'clipboard');
          item
            .setTitle(action.title)
            .setIcon(action.icon)
            .onClick(() => {
              attempt(action.id, () => {
                if (
                  canvas.selection.size === selection.length &&
                  selection.every(n => canvas.selection.has(n))
                )
                  run(canvas, action);
              });
            });
        }),
      );
    }
  }

  // These are private Canvas events. A missing menu must never prevent
  // command registration or break another workspace event handler.
  attempt('canvas:node-menu', () =>
    plugin.registerEvent(
      workspace.on('canvas:node-menu', (menu, node) => {
        attempt('canvas:node-menu', () => addItems(menu, node.canvas, true));
      }),
    ),
  );
  attempt('canvas:selection-menu', () =>
    plugin.registerEvent(
      workspace.on('canvas:selection-menu', (menu, canvas) => {
        attempt('canvas:selection-menu', () => addItems(menu, canvas, false));
      }),
    ),
  );
  for (const action of actions) {
    attempt(action.id, () =>
      plugin.addCommand({
        id: action.id,
        name: action.name,
        checkCallback: checking =>
          attempt(action.id, () => {
            const view = workspace.activeLeaf?.view;
            if (view?.getViewType() !== 'canvas') return false;
            const canvas = (view as {canvas?: unknown}).canvas;
            if (!action.available(canvas)) return false;
            if (!checking) run(canvas, action);
            return true;
          }) ?? false,
      }),
    );
  }
}
