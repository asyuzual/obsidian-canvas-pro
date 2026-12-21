import {canEmbed, canLink, copyLink} from './card-links';
import {Notice, setTooltip, View} from 'obsidian';
import {hasNativeControls, iconButton} from './tool-button';
import type {EventRef, Menu, Plugin} from 'obsidian';
import {toggleCardBorders, willHideBorders} from './card-borders';
import {label} from './language';
import {attempt} from './lifecycle';
import {
  canCopyCards,
  canDuplicateCards,
  canUseCards,
  copyCards,
  duplicateCards,
} from './card-actions';

declare module 'obsidian' {
  interface Workspace {
    on(
      name: 'canvas:node-menu' | 'canvas:selection-menu',
      callback: (menu: Menu, target: unknown) => void,
    ): EventRef;
  }
}

const BORDER_ICON = 'square-dashed';

function borderTitle(hide: boolean | undefined) {
  if (hide === undefined) return;
  return hide
    ? label('隐藏边框和背景', 'Hide border and background')
    : label('恢复边框和背景', 'Restore border and background');
}

/** Native Canvas detaches the floating menu and rebuilds its children as
 * the selection changes. A single card can enter editing without a rebuild. */
export function installSelectionTools(
  canvas: unknown,
  wrapper: HTMLElement | undefined,
  getZen: () => {readonly active: boolean; toggle(): void} | null | undefined,
  getPin: () => {pressed: boolean; title: string; run(): void} | undefined,
) {
  const win = wrapper?.ownerDocument.defaultView;
  if (!wrapper || !win?.MutationObserver) return null;
  function control(name: string, icon: string, action: () => void) {
    const el = iconButton(null, icon, undefined, action);
    el.classList.add('canvas-lod-' + name + '-toggle');
    return el;
  }
  const border = control('border', BORDER_ICON, () => {
    if (!attempt('toggle card borders', () => toggleCardBorders(canvas)))
      new Notice(
        label(
          '无法切换卡片边框和背景。',
          'Could not toggle card borders and backgrounds.',
        ),
      );
  });
  const pin = control('pin', 'pin', () => {
    attempt('toggle preview pin', () => getPin()?.run());
  });
  const zen = control('zen', 'focus', () => {
    attempt('toggle Zen', () => getZen()?.toggle());
  });
  zen.append('Zen');
  function state(button: HTMLElement, pressed: boolean, title: string) {
    if (button.getAttribute('aria-pressed') === String(pressed)) return;
    button.setAttribute('aria-pressed', String(pressed));
    setTooltip(button, title, {placement: 'top'});
  }

  const board = canvas as {
    canvasEl?: HTMLElement;
    menu?: {menuEl: HTMLElement; render?(): void};
    selection?: ReadonlySet<{nodeEl?: HTMLElement}>;
  };
  let menu: HTMLElement | null = null;
  const classes = {attributes: true, attributeFilter: ['class']};
  // Canvas measures the row before observers run. Ask it to recenter
  // once after changing the width, respecting its native viewport limits.
  function recenter() {
    if (!menu?.isConnected) return;
    attempt('position selection tools', () => {
      if (board.menu?.menuEl === menu) board.menu.render?.();
    });
  }
  // Update all controls before asking Canvas to measure the row. A
  // change of pressed state alone must not reposition the native menu.
  function place(
    row: HTMLElement | null,
    showBorder: boolean,
    showPin: boolean,
    showZen: boolean,
  ) {
    if (
      border.parentElement === (showBorder ? row : null) &&
      pin.parentElement === (showPin ? row : null) &&
      zen.parentElement === (showZen ? row : null)
    )
      return;
    if (!showBorder) border.remove();
    if (!showPin) pin.remove();
    if (!showZen) zen.remove();
    const insert = () => {
      if (!row) return;
      if (showBorder && border.parentElement !== row) {
        const palette = row.querySelector('.lucide-palette')?.closest('button');
        if (palette) palette.after(border);
        else if (pin.parentElement === row) pin.before(border);
        else if (zen.parentElement === row) zen.before(border);
        else row.appendChild(border);
      }
      if (showPin && pin.parentElement !== row) {
        if (zen.parentElement === row) zen.before(pin);
        else row.appendChild(pin);
      }
      if (showZen && zen.parentElement !== row) row.appendChild(zen);
    };
    insert();
    recenter();
    if (row?.isConnected) insert();
  }
  const refresh = () => {
    observer.disconnect();
    observer.observe(wrapper, {...classes, childList: true});
    menu = wrapper.querySelector<HTMLElement>(
      ':scope > .canvas-menu-container > .canvas-menu',
    );
    if (menu) {
      observer.observe(menu, {childList: true});
      // Commands and the context menu can also toggle Zen.
      if (board.canvasEl) observer.observe(board.canvasEl, classes);
      if (board.selection?.size === 1) {
        for (const {nodeEl} of board.selection)
          if (nodeEl) observer.observe(nodeEl, classes);
      }
    }
    if (!hasNativeControls(menu)) return place(null, false, false, false);
    const hide = attempt('border control', () => willHideBorders(canvas));
    if (hide !== undefined) state(border, !hide, borderTitle(hide)!);
    const preview = attempt('preview pin', getPin);
    if (preview) state(pin, preview.pressed, preview.title);
    // Groups can be focused even though they have no card border.
    const focus = getZen();
    const showZen = !!focus && (hide !== undefined || canUseCards(canvas));
    if (showZen)
      state(
        zen,
        focus.active,
        focus.active
          ? label('退出 Zen (Esc / Enter)', 'Exit Zen (Esc / Enter)')
          : label(
              'Zen · 聚焦选中卡片和直接相连的卡片',
              'Zen · Focus on the selection and its neighbors',
            ),
      );
    place(menu, hide !== undefined, !!preview, showZen);
  };
  const observer = new win.MutationObserver(() =>
    attempt('selection tools', refresh),
  );
  const destroy = () => {
    observer.disconnect();
    place(null, false, false, false);
  };
  try {
    refresh();
    return {refresh, destroy};
  } catch (error) {
    destroy();
    throw error;
  }
}

export function registerCardActions(
  plugin: Plugin,
  embeds: boolean,
  addStudyItems: (
    menu: Menu,
    canvas: unknown,
    unchanged: () => boolean,
  ) => void,
) {
  const workspace = plugin.app.workspace;
  const actions = [
    {
      id: 'copy-cards',
      name: label('复制选中卡片', 'Copy selected cards'),
      title: (c: unknown) =>
        canCopyCards(c) ? label('复制卡片', 'Copy card') : undefined,
      icon: 'copy',
      run: copyCards,
    },
    {
      id: 'copy-card-link',
      name: label('复制卡片链接', 'Copy link to card'),
      title: (c: unknown) =>
        canLink(c) ? label('复制卡片链接', 'Copy link to card') : undefined,
      icon: 'link',
      run: (c: unknown) => {
        void copyLink(plugin.app, c);
        return true;
      },
    },
    {
      id: 'copy-card-embed',
      name: label('复制卡片嵌入链接', 'Copy embed link'),
      title: (c: unknown) =>
        embeds && canEmbed(c)
          ? label('复制卡片嵌入链接', 'Copy embed link')
          : undefined,
      icon: 'panels-top-left',
      run: (c: unknown) => {
        void copyLink(plugin.app, c, true);
        return true;
      },
    },
    {
      id: 'duplicate-cards',
      name: label('为选中卡片创建副本', 'Duplicate selected cards'),
      title: (c: unknown) =>
        canDuplicateCards(c) ? label('创建副本', 'Duplicate') : undefined,
      icon: 'files',
      run: duplicateCards,
    },
    {
      id: 'toggle-card-borders',
      name: label(
        '切换选中卡片的边框和背景',
        'Toggle borders and backgrounds on selected cards',
      ),
      title: (canvas: unknown) => borderTitle(willHideBorders(canvas)),
      icon: BORDER_ICON,
      run: toggleCardBorders,
    },
  ] as const;
  type Action = (typeof actions)[number];

  function run(canvas: unknown, action: Action) {
    const result = attempt(action.id, () => action.run(canvas));
    if (result === true) return;
    if (result === 'partial' || result === 'unconfirmed') {
      new Notice(
        result === 'partial'
          ? label(
              '部分卡片或连线未能创建。请先检查画布，重试前撤销本次操作。',
              'Some cards or connections are missing. Check the canvas and undo this edit before retrying.',
            )
          : label(
              '画布可能已更改，无法确认副本或保存状态。请先检查画布，避免重复创建。',
              'The canvas may have changed. Could not verify the copies or the save. Check the canvas before retrying.',
            ),
      );
      return;
    }
    new Notice(
      label(
        '卡片操作未完成，请检查选区和画布锁定状态。',
        'Card action failed. Check the selection and canvas lock.',
      ),
    );
  }

  function addItems(menu: Menu, canvas: unknown, single: boolean) {
    const board = canvas as {selection: ReadonlySet<unknown>};
    const original = [...board.selection];
    function unchanged() {
      const current = board.selection;
      return (
        current.size === original.length && original.every(n => current.has(n))
      );
    }
    attempt('study menu', () => addStudyItems(menu, canvas, unchanged));
    for (const action of actions) {
      // Desktop Canvas already provides Copy for a multi-selection.
      if (!single && action.id === 'copy-cards') continue;
      attempt(action.id, () => {
        const title = action.title(canvas);
        if (!title) return;
        menu.addItem(item => {
          item.setSection?.(single ? 'canvas' : 'clipboard');
          item
            .setTitle(title)
            .setIcon(action.icon)
            .onClick(() => {
              if (attempt(action.id, unchanged)) run(canvas, action);
            });
        });
      });
    }
  }

  // These are private Canvas events. A missing menu must never prevent
  // command registration or break another workspace event handler.
  for (const name of ['canvas:node-menu', 'canvas:selection-menu'] as const) {
    const single = name === 'canvas:node-menu';
    const show = (menu: Menu, target: unknown) => {
      attempt(name, () => {
        const canvas = single ? (target as {canvas: unknown}).canvas : target;
        addItems(menu, canvas, single);
      });
    };
    attempt(name, () => plugin.registerEvent(workspace.on(name, show)));
  }
  for (const action of actions) {
    if (action.id === 'copy-card-embed' && !embeds) continue;
    attempt(action.id, () =>
      plugin.addCommand({
        id: action.id,
        name: action.name,
        checkCallback: checking =>
          attempt(action.id, () => {
            const view = workspace.getActiveViewOfType(View);
            if (view?.getViewType() !== 'canvas') return false;
            const canvas = (view as {canvas?: unknown}).canvas;
            if (!action.title(canvas)) return false;
            if (!checking) run(canvas, action);
            return true;
          }) ?? false,
      }),
    );
  }
}
