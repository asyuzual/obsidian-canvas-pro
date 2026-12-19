import {setIcon, setTooltip} from 'obsidian';
import type {Cleanup} from './lifecycle';

/** Register cleanup before host icon or tooltip creation can throw. */
export function toolButton(
  menu: HTMLElement,
  toolbar: Cleanup,
  name: string,
  icon: string,
  label: string,
  action: (event: MouseEvent) => void,
) {
  const el = menu.createEl('button', {
    cls: 'canvas-card-menu-button clickable-icon canvas-lod-' + name,
    attr: {'aria-label': label},
  });
  toolbar.add(() => el.remove());
  setIcon(el, icon);
  setTooltip(el, label, {placement: 'top'});
  el.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('click', action);
  return el;
}

export function iconButton(
  parent: HTMLElement | null,
  icon: string,
  title: string | undefined,
  action: () => void,
) {
  const button = parent ? parent.createEl('button') : createEl('button');
  button.className = 'clickable-icon';
  button.type = 'button';
  setIcon(button, icon);
  if (title) {
    button.ariaLabel = title;
    setTooltip(button, title, {placement: 'top'});
  }
  button.addEventListener('pointerdown', event => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('click', event => {
    event.stopPropagation();
    action();
  });
  return button;
}

// Neither toolbar should mistake the other's controls for a native menu
// while Canvas clears the row or replaces it during a selection change.
export function hasNativeControls(menu: HTMLElement | null) {
  return menu?.querySelector(
    ':scope > .clickable-icon:not(.canvas-lod-table-action, .canvas-lod-border-toggle, .canvas-lod-pin-toggle, .canvas-lod-zen-toggle)',
  );
}
