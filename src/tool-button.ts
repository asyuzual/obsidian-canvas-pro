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
  parent: HTMLElement,
  icon: string,
  title: string,
  action: () => void,
) {
  const button = parent.createEl('button', {
    cls: 'clickable-icon',
    attr: {type: 'button', 'aria-label': title},
  });
  setIcon(button, icon);
  setTooltip(button, title, {placement: 'top'});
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
