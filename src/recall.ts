import {recallSource} from './recall-source';
import type {App} from 'obsidian';
import {Notice} from 'obsidian';
import {label} from './language';
import {Cleanup, attempt} from './lifecycle';
import {reviewBar} from './recall-bar';
import {scope, addHighlights, isReviewKey, reviewCards} from './recall-items';
import type {RecallBoard} from './recall-items';
import type {LegacyPrompt, RecallMemory} from './recall-memory';
import {toolButton} from './tool-button';

const CLOZE = 'canvas-lod-cloze';
const MODE = 'canvas-lod-recalling';

// Inline paint can override any theme selector. Suspend only those properties
// on covered answers, preserving font metrics, wrapping and the source note.
const paint =
  /^(?:background(?:-|$)|color$|box-shadow$|text-(?:decoration|shadow)|-webkit-text-(?:fill|stroke))/;
const masked = new WeakMap<HTMLElement, () => void>();

function cover(mark: HTMLElement) {
  const raw = mark.getAttribute('style');
  if (!raw) return;
  const style = mark.style;
  const props = Array.from(style)
    .filter(name => paint.test(name))
    .map(name => [
      name,
      style.getPropertyValue(name),
      style.getPropertyPriority(name),
    ]);
  if (!props.length) return;
  for (const [name] of props) style.removeProperty(name);
  const remaining = mark.getAttribute('style');
  masked.set(mark, () => {
    if (mark.getAttribute('style') === remaining)
      mark.setAttribute('style', raw);
    else {
      // Another plugin can change the mark while this round is open.
      for (const [name, value, priority] of props)
        if (!style.getPropertyValue(name))
          style.setProperty(name, value, priority);
    }
  });
}

function uncover(mark: HTMLElement) {
  masked.get(mark)?.();
  masked.delete(mark);
}

function restore(mark: HTMLElement) {
  uncover(mark);
  mark.classList.remove(CLOZE);
  for (const attr of [
    'data-cif-hidden',
    'aria-label',
    'role',
    'tabindex',
    'data-cif-current',
  ])
    mark.removeAttribute(attr);
}

function begin(
  app: App,
  board: RecallBoard,
  memory: RecallMemory,
  due: boolean,
  stop: (focusCanvas?: boolean) => void,
  cleanup: Cleanup,
  selection: ReadonlySet<string> | null = scope(board),
) {
  const {canvasEl: layer, wrapperEl: wrapper} = board;
  const file = board.view.file;
  const win = wrapper.ownerDocument.defaultView!;
  const shown = new Set<string>();
  const answered = new Set<string>();
  const marks = new Map<HTMLElement, string>();
  const legacy = new Map<string, LegacyPrompt>();
  const schedules = new Map<string, ReturnType<RecallMemory['snapshot']>>();
  let hasHighlights = false;
  let current: string | undefined;
  const bar = reviewBar(wrapper, toggleAll, grade, () => stop(true));
  cleanup.add(bar.remove);
  layer.classList.add(MODE);
  wrapper.classList.add('canvas-lod-review-active');
  cleanup.add(() => {
    layer.classList.remove(MODE);
    wrapper.classList.remove('canvas-lod-review-active');
    for (const mark of marks.keys()) restore(mark);
    marks.clear();
  });

  function render() {
    let hidden = false;
    let active = false;
    for (const [el, key] of marks) {
      const covered = !shown.has(key);
      const here = current === key && !answered.has(key);
      hidden ||= covered;
      active ||= here;
      if (el.dataset.cifHidden !== String(covered)) {
        el.dataset.cifHidden = String(covered);
        if (covered) {
          cover(el);
          el.setAttribute('aria-label', label('揭晓答案', 'Reveal answer'));
        } else {
          uncover(el);
          el.removeAttribute('aria-label');
        }
      }
      el.toggleAttribute('data-cif-current', here);
    }
    if (!active) current = undefined;
    bar.show(active, hidden);
  }

  function toggleAll() {
    const show = Array.from(marks.values()).some(key => !shown.has(key));
    for (const key of marks.values()) {
      if (show) shown.add(key);
      else shown.delete(key);
    }
    current = undefined;
    render();
  }

  // Revealing (including Reveal all) is never a grade.
  function grade(remembered: boolean) {
    const key = current;
    if (!key || answered.has(key)) return;
    answered.add(key);
    current = undefined;
    render();
    void memory
      .grade(key, remembered, schedules.get(key), legacy.get(key))
      .then(saved => {
        if (saved === 'stale') {
          new Notice(
            label(
              '这道题的进度已更新，本次跳过。',
              'Review progress changed. This answer was skipped.',
            ),
          );
          return;
        }
        if (saved) return;
        answered.delete(key);
        new Notice(
          label(
            '未能保存，重新揭晓后可重试。',
            'Review not saved. Reveal again to retry.',
          ),
        );
      });
  }

  function reveal(event: Event) {
    if (event instanceof win.MouseEvent && event.button !== 0) return;
    const target = event.target as Element | null;
    let el = target?.closest?.<HTMLElement>('mark.' + CLOZE);
    // Canvas shields the content of unselected cards to allow dragging.
    // Only pierce that card's shield for a direct hit on one of its blanks.
    if (
      !el &&
      target?.classList?.contains('canvas-node-content-blocker') &&
      event instanceof win.MouseEvent
    ) {
      const card = target.closest('.canvas-node');
      const match = target.ownerDocument
        .elementsFromPoint(event.clientX, event.clientY)
        .find(
          hit =>
            hit.classList.contains(CLOZE) &&
            hit.closest('.canvas-node') === card,
        );
      if (match?.instanceOf(win.HTMLElement)) el = match;
    }
    const key = el && marks.get(el);
    if (!el || !key || board.isHoldingSpace) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click' && event.type !== 'keydown') return;
    if (shown.has(key)) {
      shown.delete(key);
      current = undefined;
    } else {
      shown.add(key);
      current = key;
    }
    render();
  }

  // The host detaches offscreen cards and reuses their DOM. Retain this
  // round's answers by prompt ID and release detached elements immediately.
  const cards = reviewCards(board, selection);
  function addCards(elements?: Iterable<HTMLElement>) {
    for (const node of cards(elements)) {
      addHighlights(
        node,
        file ? recallSource(app, file.path) : '',
        (mark, key, previous) => {
          if (previous) legacy.set(key, previous);
          hasHighlights = true;
          if (due && !schedules.has(key)) {
            if (!memory.due(key, previous)) return;
            schedules.set(key, memory.snapshot(key, previous));
          }
          mark.classList.add(CLOZE);
          mark.setAttribute('role', 'button');
          mark.tabIndex = 0;
          marks.set(mark, key);
        },
      );
    }
  }
  const nodes = '.canvas-node';
  addCards();
  if (!marks.size) {
    new Notice(
      hasHighlights
        ? label(
            '当前范围没有需要复习的高亮。',
            'No highlights to review in this area.',
          )
        : label(
            '未找到高亮。用 ==文字== 标记，再退出编辑。',
            'No highlights here. Mark ==text== and finish editing.',
          ),
    );
    stop();
    return;
  }
  render();
  const events = new win.AbortController();
  const options = {capture: true, signal: events.signal};
  cleanup.add(() => events.abort());
  // Capture ahead of Canvas's own drag-to-select handler.
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick'])
    (wrapper.parentElement ?? wrapper).addEventListener(type, reveal, options);
  win.addEventListener(
    'keydown',
    event => {
      if (!isReviewKey(wrapper, event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        stop(true);
      } else reveal(event);
    },
    options,
  );

  const observer = new win.MutationObserver(records => {
    if (
      board.view.file !== file ||
      wrapper.classList.contains('canvas-lod-inking')
    )
      return stop();
    const changed = new Set<HTMLElement>();
    let detached = false;
    for (const r of records) {
      if (r.type === 'attributes') {
        if ((r.target as Element).matches('.canvas-node.is-editing'))
          return stop();
        continue;
      }
      if (r.target === layer) {
        for (const n of Array.from(r.addedNodes)) {
          if (n.instanceOf(win.HTMLElement) && n.matches(nodes)) changed.add(n);
        }
        detached ||= r.removedNodes.length > 0;
        continue;
      }
      const target =
        r.target.nodeType === 1
          ? (r.target as Element)
          : r.target.parentElement;
      if (target?.instanceOf(win.SVGElement)) continue;
      const el = target?.closest<HTMLElement>(nodes);
      if (el) changed.add(el);
    }
    if (!detached && !changed.size) return;
    for (const mark of marks.keys()) {
      if (
        !layer.contains(mark) ||
        changed.has(mark.closest<HTMLElement>(nodes)!)
      ) {
        restore(mark);
        marks.delete(mark);
      }
    }
    addCards(changed);
    render();
  });
  cleanup.add(() => observer.disconnect());
  const classes = {attributes: true, attributeFilter: ['class']};
  observer.observe(wrapper, classes);
  observer.observe(layer, {
    ...classes,
    childList: true,
    characterData: true,
    subtree: true,
  });
}

export function installRecall(value: unknown, memory: RecallMemory, app: App) {
  const board = value as RecallBoard;
  const wrapper = board?.wrapperEl;
  const layer = board?.canvasEl;
  if (
    !layer?.classList ||
    !wrapper?.ownerDocument.defaultView ||
    !board.view ||
    !board.nodes?.values ||
    !board.nodes.get ||
    !board.selection?.has
  )
    return null;
  const lifetime = new Cleanup();
  let round: Cleanup | undefined;
  let request = 0;
  let button: HTMLButtonElement | undefined;
  const stop = (focusCanvas = false) => {
    request++;
    round?.dispose();
    round = undefined;
    button?.setAttribute('aria-pressed', 'false');
    // A removed toolbar button leaves focus on the document body. Restore
    // keyboard control on explicit exits, never on an editor or tab switch.
    if (focusCanvas && wrapper.isConnected)
      wrapper.focus({preventScroll: true});
  };
  const toggle = (due = false, selection?: ReadonlySet<string> | null) => {
    request++;
    if (round) return stop(true);
    if (
      wrapper.classList.contains('canvas-lod-inking') ||
      layer.querySelector(':scope > .canvas-node.is-editing')
    ) {
      new Notice(
        label('先退出批注或编辑。', 'Finish drawing or editing first.'),
      );
      return;
    }
    round = new Cleanup();
    button?.setAttribute('aria-pressed', 'true');
    try {
      begin(app, board, memory, due, stop, round, selection);
    } catch (err) {
      stop();
      throw err;
    }
  };
  // A late disk read must not start a round after switching views or
  // unloading. Opening a manual round cancels a pending smart round too.
  const smart = () => {
    if (round) return stop(true);
    const token = ++request;
    const file = board.view.file;
    const selection = attempt('review scope', () => scope(board));
    if (selection === undefined) return;
    void memory.load().then(loaded => {
      if (token !== request || board.view.file !== file) return;
      if (!loaded) {
        new Notice(
          label(
            '未能读取复习进度，请重试。',
            'Could not load review progress. Try again.',
          ),
        );
        return;
      }
      toggle(true, selection);
    });
  };
  const menu = wrapper.querySelector<HTMLElement>('.canvas-card-menu');
  if (menu)
    button = attempt('recall button', () =>
      toolButton(
        menu,
        lifetime,
        'recall-tool',
        'book-open-check',
        label('智能复习高亮', 'Smart review'),
        smart,
      ),
    );
  lifetime.add(stop);
  return {
    get active() {
      return !!round;
    },
    toggle,
    smart,
    stop,
    destroy: () => lifetime.dispose(),
  };
}
