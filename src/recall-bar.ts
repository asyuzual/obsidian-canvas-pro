import {setIcon, setTooltip} from 'obsidian';
import {label} from './language';

export function reviewBar(
  wrapper: HTMLElement,
  toggleAll: () => void,
  grade: (remembered: boolean) => void,
  exit: () => void,
) {
  const bar = wrapper.ownerDocument.createElement('div');
  bar.className = 'canvas-lod-recall-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', label('原地复习', 'Active Recall'));
  const title = bar.createSpan({cls: 'canvas-lod-recall-title'});
  setIcon(title, 'book-open-check');
  title.createSpan({text: label('复习', 'Recall')});
  function button(action: string, text: string, fn: () => void) {
    const el = bar.createEl('button', {
      text,
      attr: {type: 'button', 'data-cif-action': action},
    });
    el.addEventListener('click', fn);
    return el;
  }
  const again = button('again', label('没想起', 'Forgot'), () => grade(false));
  const good = button('good', label('记得', 'Remembered'), () => grade(true));
  const all = button('all', '', toggleAll);
  const close = button('close', '', exit);
  const name = label('结束复习 (Esc)', 'End review (Esc)');
  close.setAttribute('aria-label', name);
  setIcon(close, 'x');
  setTooltip(close, name, {placement: 'bottom'});
  for (const event of [
    'pointerdown',
    'mousedown',
    'click',
    'dblclick',
    'contextmenu',
  ])
    bar.addEventListener(event, e => e.stopPropagation());
  wrapper.appendChild(bar);
  return {
    remove: () => bar.remove(),
    show(grading: boolean, hidden: boolean) {
      again.hidden = good.hidden = !grading;
      all.textContent = hidden
        ? label('全部揭晓', 'Reveal all')
        : label('重新遮住', 'Hide all');
    },
  };
}
