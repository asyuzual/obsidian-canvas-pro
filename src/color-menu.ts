import {type App, setIcon, setTooltip} from 'obsidian';
import {label} from './language';
import {attempt, Cleanup} from './lifecycle';
import {isPreset, ownsColorTargets, RecentColors} from './recent-colors';

interface ColorTarget {
  id: string;
  getData(): {color?: string};
}

interface Board {
  menu: {menuEl: HTMLElement};
  wrapperEl: HTMLElement;
  nodes: ReadonlyMap<string, ColorTarget>;
  edges?: ReadonlyMap<string, ColorTarget>;
  selection: ReadonlySet<ColorTarget>;
  readonly: boolean;
  view: {file: unknown};
}

function addRow(
  picker: HTMLElement,
  colors: string[],
  apply: (color: string) => void,
) {
  const title = label('最近使用的颜色', 'Recent colors');
  const row = createDiv({
    cls: 'canvas-lod-recent-colors',
    attr: {role: 'group', 'aria-label': title},
  });
  const icon = row.createDiv({cls: 'canvas-lod-recent-icon'});
  setIcon(icon, 'history');
  setTooltip(icon, title);
  if (!colors.length)
    row.createSpan({
      cls: 'canvas-lod-recent-empty',
      text: label(
        '最近用过的颜色会显示在这里',
        'Recent colors will appear here',
      ),
    });
  for (const color of colors) {
    const preset = isPreset(color);
    const name = preset ? label('预设色 ', 'Preset ') + color : color;
    const swatch = row.createEl('button', {
      cls: 'canvas-color-picker-item',
      attr: {type: 'button', 'aria-label': name},
    });
    if (preset) swatch.classList.add('mod-canvas-color-' + color);
    else swatch.style.setProperty('--canvas-color', color);
    setTooltip(swatch, name);
    swatch.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    swatch.addEventListener('click', event => {
      event.stopPropagation();
      if (swatch.isConnected) attempt('apply recent color', () => apply(color));
    });
  }
  picker.appendChild(row);
  return row;
}

// Only watch layout while the extra row is visible. Native Canvas positions
// its submenu below the toolbar even when the pane clips the second row.
function position(picker: HTMLElement, board: Board, cleanup: Cleanup) {
  const toolbar = board.menu.menuEl;
  const container = toolbar.parentElement;
  const win = toolbar.ownerDocument.defaultView;
  if (!container || !win) return;
  const update = () => {
    const pane = board.wrapperEl.getBoundingClientRect();
    const bar = toolbar.getBoundingClientRect();
    const below = pane.bottom - bar.bottom;
    const above = bar.top - pane.top;
    picker.classList.toggle(
      'canvas-lod-colors-above',
      below < picker.offsetHeight + 5 && above > below,
    );
  };
  const movement = new win.MutationObserver(update);
  const resize = new win.ResizeObserver(update);
  cleanup.add(() => {
    movement.disconnect();
    resize.disconnect();
    picker.classList.remove('canvas-lod-colors-above');
  });
  movement.observe(container, {attributes: true, attributeFilter: ['style']});
  resize.observe(board.wrapperEl);
  update();
}

/** Canvas creates the native palette on demand and removes it on commit.
 * Keep its own color handler in charge of multi-selection, undo and saving. */
export function installColorMenu(value: unknown, app: App) {
  const board = value as Board;
  const toolbar = board?.menu?.menuEl;
  const win = toolbar?.ownerDocument.defaultView;
  if (
    !win ||
    !board.wrapperEl ||
    !board.selection ||
    !board.nodes?.get ||
    !board.view
  )
    return null;

  const history = new RecentColors(app);
  const open = new Cleanup();
  let current: HTMLElement | undefined;
  const refresh = () => {
    const picker =
      toolbar.querySelector<HTMLElement>(':scope > .canvas-submenu') ??
      undefined;
    if (picker === current) return;
    open.dispose();
    current = picker;
    const input = picker?.querySelector<HTMLInputElement>(
      '.canvas-color-picker-custom > input[type="color"]',
    );
    if (!picker || !input) return;
    const file = board.view.file;
    const targets = [...board.selection];
    const ownsTargets = () =>
      board.view.file === file &&
      board.menu.menuEl === toolbar &&
      ownsColorTargets(board, targets);
    const valid = () =>
      !board.readonly &&
      ownsTargets() &&
      board.selection.size === targets.length &&
      targets.every(target => board.selection.has(target));
    if (!valid()) return;

    const applied = (color: string) =>
      targets.every(target => target.getData().color?.toLowerCase() === color);
    const initial = input.value;
    const startedHere = applied(initial);
    let preview: string | undefined;
    const onInput = () => {
      preview = input.value;
    };
    const commit = (color: string) => {
      preview = undefined;
      attempt('remember canvas color', () => {
        if (valid() && applied(color)) history.remember(color);
      });
    };
    const onChange = () => commit(input.value);
    input.addEventListener('input', onInput);
    input.addEventListener('change', onChange);
    open.add(() => {
      input.removeEventListener('input', onInput);
      input.removeEventListener('change', onChange);
      // The system picker can close after a stream of input events without
      // firing change. Selection may already have moved to a different card.
      const last = preview;
      if (
        last &&
        (!startedHere || last !== initial) &&
        ownsTargets() &&
        applied(last)
      )
        history.remember(last);
    });

    const presets = new Map<string, HTMLElement>();
    for (const option of Array.from(
      picker.querySelectorAll<HTMLElement>(
        ':scope > .canvas-color-picker-item',
      ),
    )) {
      const id = option.className.match(/\bmod-canvas-color-([1-6])\b/)?.[1];
      if (!id) continue;
      presets.set(id, option);
      const choose = () => commit(id);
      option.addEventListener('click', choose);
      open.add(() => option.removeEventListener('click', choose));
    }

    const apply = (color: string) => {
      if (!valid() || !input.isConnected || !picker.contains(input)) return;
      if (isPreset(color)) {
        presets.get(color)?.click();
        return;
      }
      input.value = color;
      input.dispatchEvent(new win.Event('change', {bubbles: true}));
    };
    let colors = history.list();
    let row = addRow(picker, colors, apply);
    // Popouts may share the App but not a window. Listen only while open.
    const refreshRow = () =>
      attempt('refresh palette', () => {
        if (!row.isConnected || !valid()) return;
        const next = history.list();
        if (colors.join() === next.join()) return;
        const active = win.document.activeElement;
        const name =
          active && row.contains(active)
            ? active.getAttribute('aria-label')
            : null;
        row.remove();
        colors = next;
        row = addRow(picker, colors, apply);
        if (name)
          Array.from(row.querySelectorAll('button'))
            .find(el => el.getAttribute('aria-label') === name)
            ?.focus({preventScroll: true});
      });
    const storage = (event: StorageEvent) => {
      if (!event.key || event.key.endsWith('canvas-lod:recent-colors'))
        refreshRow();
    };
    open.add(history.subscribe(refreshRow));
    win.addEventListener('focus', refreshRow);
    win.addEventListener('storage', storage);
    open.add(() => {
      win.removeEventListener('focus', refreshRow);
      win.removeEventListener('storage', storage);
    });
    picker.classList.add('canvas-lod-color-picker');
    open.add(() => {
      row.remove();
      picker.classList.remove('canvas-lod-color-picker');
    });
    position(picker, board, open);
  };

  const sync = () => attempt('canvas color menu', refresh);
  const observer = new win.MutationObserver(sync);
  observer.observe(toolbar, {childList: true});
  sync();
  return () => {
    observer.disconnect();
    open.dispose();
  };
}
