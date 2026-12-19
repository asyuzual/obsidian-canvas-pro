import {label} from './language';
import {attempt} from './lifecycle';
import {hasNativeControls, iconButton} from './tool-button';

type Action = 'insert' | 'row' | 'column';
type State = 'insert' | {row: boolean; column: boolean} | undefined;

/** Share the native selection bar so table controls never cover a cell. */
export function tableToolbar(
  host: HTMLElement,
  recenter: () => void,
  run: (action: Action) => void,
) {
  function control(action: Action, icon: string, title: string) {
    const button = iconButton(null, icon, title, () => {
      if (host.contains(button)) attempt('table action', () => run(action));
    });
    button.classList.add('canvas-lod-table-action');
    button.dataset.cifTableAction = action;
    button.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
    button.addEventListener('dblclick', e => e.stopPropagation());
    return button;
  }
  const insert = control('insert', 'table', label('插入表格', 'Insert table'));
  const row = control('row', 'panel-top', label('表头行', 'Header row'));
  const column = control(
    'column',
    'panel-left',
    label('表头列', 'Header column'),
  );
  let mode: 'insert' | 'headers' | undefined;
  const observer = new host.ownerDocument.defaultView!.MutationObserver(() =>
    attempt('table toolbar', refresh),
  );

  function place(menu: HTMLElement | null) {
    const target = hasNativeControls(menu) ? menu : null;
    let changed = false;
    for (const button of [insert, row, column]) {
      const visible = mode === (button === insert ? 'insert' : 'headers');
      const parent = visible ? target : null;
      if (button.parentElement === parent) continue;
      if (parent) parent.appendChild(button);
      else button.remove();
      changed = true;
    }
    return changed;
  }

  function refresh() {
    observer.disconnect();
    const find = () =>
      host.querySelector<HTMLElement>(
        ':scope > .canvas-menu-container > .canvas-menu',
      );
    const menu = find();
    if (place(menu) && menu?.isConnected) {
      attempt('position table controls', recenter);
      // A native render can replace the entire row synchronously.
      place(find());
    }
    if (!mode) return;
    const container = host.querySelector(':scope > .canvas-menu-container');
    const current = container?.querySelector(':scope > .canvas-menu');
    for (const el of [host, container, current])
      if (el) observer.observe(el, {childList: true});
  }

  function show(state: State) {
    if (state && state !== 'insert') {
      row.setAttribute('aria-pressed', String(state.row));
      column.setAttribute('aria-pressed', String(state.column));
    }
    const next = state && (state === 'insert' ? 'insert' : 'headers');
    if (next === mode) return;
    mode = next;
    refresh();
  }
  return {show, destroy: () => show(undefined)};
}
