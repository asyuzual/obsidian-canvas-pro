import {type App, setIcon, setTooltip} from 'obsidian';
import {label} from './language';
import {attempt, Cleanup} from './lifecycle';
import {RecentColors} from './recent-colors';

interface Card {
  id: string;
  getData(): {color?: string};
}

interface Board {
  menu: {menuEl: HTMLElement};
  wrapperEl: HTMLElement;
  nodes: ReadonlyMap<string, Card>;
  selection: ReadonlySet<Card>;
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
  for (const color of colors) {
    const swatch = row.createEl('button', {
      cls: 'canvas-color-picker-item',
      attr: {type: 'button', 'aria-label': color},
    });
    swatch.style.setProperty('--canvas-color', color);
    setTooltip(swatch, color);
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
    const cards = [...board.selection];
    const valid = () =>
      !board.readonly &&
      board.view.file === file &&
      board.menu.menuEl === toolbar &&
      cards.length > 0 &&
      board.selection.size === cards.length &&
      cards.every(c => board.nodes.get(c.id) === c && board.selection.has(c));
    if (!valid()) return;

    // Dragging the system picker emits many input events. A change is a
    // committed choice. Verify that Canvas accepted it before remembering it.
    const remember = () =>
      attempt('remember canvas color', () => {
        if (
          valid() &&
          cards.every(c => c.getData().color?.toLowerCase() === input.value)
        )
          history.remember(input.value);
      });
    input.addEventListener('change', remember);
    open.add(() => input.removeEventListener('change', remember));

    const colors = history.list();
    if (!colors.length) return;
    const row = addRow(picker, colors, color => {
      if (!valid() || !input.isConnected || !picker.contains(input)) return;
      input.value = color;
      input.dispatchEvent(new win.Event('change', {bubbles: true}));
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
