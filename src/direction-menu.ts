import type {Menu} from 'obsidian';
import {reversibleEdge, reverseArrow, trackArrowHistory} from './edge-actions';
import {label} from './language';
import {attempt} from './lifecycle';

// Canvas builds the direction menu synchronously and does not emit a
// workspace event for it. setParentElement is called before showAtPosition,
// while addItem still works. Only act on a registered Canvas toolbar.
export function installDirectionMenus(proto: Menu, failed: () => void) {
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'setParentElement');
  const original = descriptor?.value as Menu['setParentElement'] | undefined;
  if (typeof original !== 'function' || !descriptor?.writable) return;
  const rows = new WeakMap<HTMLElement, (menu: Menu) => void>();
  const extended = new WeakSet<Menu>();
  let active = true;

  const wrapped = function (this: Menu, button: HTMLElement) {
    const result = original.call(this, button);
    if (active)
      attempt('line direction menu', () => {
        const row = button.parentElement;
        const add = row && rows.get(row);
        if (
          add &&
          !extended.has(this) &&
          button.matches('button.clickable-icon') &&
          button.querySelector('.lucide-arrow-right, .lucide-move-horizontal')
        ) {
          extended.add(this);
          add(this);
        }
      });
    return result;
  };
  proto.setParentElement = wrapped;
  return {
    mount(canvas: unknown) {
      const board = canvas as {menu?: {menuEl?: HTMLElement}};
      const row = board?.menu?.menuEl;
      if (!row || rows.has(row)) return null;
      const history = trackArrowHistory(canvas);
      const add = (menu: Menu) => {
        const edge = reversibleEdge(canvas);
        if (!edge || board.menu?.menuEl !== row) return;
        // Named sections sort ahead of the native unsectioned choices.
        menu.addSeparator();
        menu.addItem(item => {
          item
            .setTitle(label('反转箭头', 'Reverse arrow'))
            .setIcon('arrow-left-right')
            .onClick(() => {
              if (!active || rows.get(row) !== add) return;
              if (attempt('reverse arrow', () => reverseArrow(canvas, edge)))
                history.remember(edge);
              else failed();
            });
        });
      };
      rows.set(row, add);
      return () => {
        if (rows.get(row) === add) rows.delete(row);
        history.destroy();
      };
    },
    destroy(this: void) {
      active = false;
      // Leave wrappers installed later by other plugins intact.
      if (proto.setParentElement === wrapped)
        Object.defineProperty(proto, 'setParentElement', descriptor);
    },
  };
}
