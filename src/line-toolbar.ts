import type {App} from 'obsidian';
import {iconButton, toolButton} from './tool-button';
import {label} from './language';
import {RecentColors} from './recent-colors';
import {color} from './line-scene';
import {Cleanup} from './lifecycle';
import type {CanvasLines, LineSelection} from './canvas-lines';
import type {CanvasInk, InkTool} from './canvas-ink';
import type {LineTool, End, LineStyle} from './line-geometry';

type Tool = LineTool | InkTool;
type Option<T> = [T, string, string];
const heads = (): Option<End>[] => [
  ['none', label('无', 'None'), 'minus'],
  ['arrow', label('箭头', 'Arrow'), 'move-right'],
  ['triangle', label('实心三角', 'Triangle'), 'play'],
  ['dot', label('圆点', 'Dot'), 'circle'],
  ['bar', label('短线', 'Bar'), 'arrow-right-to-line'],
];

function inkIcon(button: HTMLElement, path: string, width = 1.8) {
  const icon = button.querySelector('svg');
  if (!icon) return;
  icon.replaceChildren();
  const stroke = icon.ownerDocument.createElementNS(
    'http://www.w3.org/2000/svg',
    'path',
  );
  stroke.setAttribute('d', path);
  stroke.setAttribute('stroke-width', String(width));
  stroke.setAttribute('stroke-linecap', 'round');
  stroke.setAttribute('stroke-linejoin', 'round');
  icon.appendChild(stroke);
}
const penPath =
  'M3 17 Q10 10 16 3 Q18 1 21 5 Q21 6 20 7 L7 20 L2 21 Z M14 6 Q17 8 18 10 M3 17 L7 20 M11 21 Q15 18 22 20';
const roughPath =
  'M2 15 Q8 4 9 10 Q9 20 14 12 T22 9 M3 15 Q8 7 8 11 Q10 19 15 12 Q20 5 21 10';
const tools = (): Option<Tool>[] => [
  ['pen', label('画笔', 'Pen'), 'pen-line'],
  ['arrow', label('箭头', 'Arrow'), 'move-up-right'],
  ['line', label('线段', 'Line'), 'minus'],
  ['eraser', label('橡皮擦', 'Eraser'), 'eraser'],
];

export function installDrawingToolbar(
  app: App,
  host: HTMLElement,
  menu: HTMLElement | undefined,
  initialInk?: CanvasInk,
  initialLines?: CanvasLines,
) {
  let ink = initialInk;
  let lines = initialLines;
  let selection: LineSelection | undefined;
  const cleanup = new Cleanup();
  let active: Tool | undefined;
  let last: Tool = ink ? 'pen' : 'arrow';
  let bar: HTMLElement | undefined;
  let closeTray: (() => void) | undefined;
  const choose = (tool: Tool) => {
    if (tool === 'pen' || tool === 'eraser') ink?.setTool(tool);
    else lines?.toggle(tool);
  };
  const toggle = () => {
    if (!active) choose(last);
    else if (active === 'pen' || active === 'eraser') ink?.stop();
    else lines?.exit();
  };
  const parent = menu ?? host.querySelector<HTMLElement>('.canvas-card-menu');
  const button = parent
    ? toolButton(
        parent,
        cleanup,
        'drawing-tools',
        'pen-line',
        label('绘图工具', 'Drawing tools'),
        toggle,
      )
    : undefined;
  if (button) inkIcon(button, penPath);
  const render = (tool?: Tool, state?: LineSelection) => {
    selection = state;
    active = tool;
    button?.setAttribute('aria-expanded', String(!!tool));
    button?.setAttribute('aria-pressed', String(!!tool));
    bar?.remove();
    closeTray = undefined;
    bar = undefined;
    if (!tool) return;
    if (tool !== 'eraser') last = tool;
    bar = host.createDiv({
      cls: 'cp-line-bar',
      attr: {role: 'toolbar', 'aria-label': label('绘图工具', 'Drawing tools')},
    });
    for (const type of [
      'pointerdown',
      'mousedown',
      'click',
      'dblclick',
    ] as const)
      bar.addEventListener(type, e => e.stopPropagation());
    const panel = bar.createDiv({cls: 'cp-draw-options'});
    panel.hidden = true;
    const row = bar.createDiv({cls: 'cp-line-row'});
    for (const [key, title, icon] of tools()) {
      if (!(key === 'pen' || key === 'eraser' ? ink : lines)) continue;
      const btn = iconButton(row, icon, title, () => {
        if (key !== active || selection?.edit) choose(key);
      });
      btn.dataset.drawTool = key;
      btn.setAttribute('aria-pressed', String(key === tool));
      if (key === 'pen') inkIcon(btn, penPath);
      if (key === 'arrow')
        inkIcon(
          btn,
          'M3 20 Q10 12 20 4 M10 5 Q17 3 21 3 Q21 8 20 14 M4 20 Q14 10 20 5',
        );
      if (key === 'line')
        inkIcon(btn, 'M2 13 Q10 11 22 12 M3 12 Q14 13 20 11.5');
    }
    if (tool === 'eraser') return;
    if (selection)
      closeTray = styleControls(
        app,
        row,
        panel,
        selection.style,
        selection.change,
        selection,
      );
    else if (ink) {
      const style = ink.penStyle;
      closeTray = styleControls(app, row, panel, style, update => {
        Object.assign(style, update);
        render('pen');
      });
    }
  };
  render();
  // Close only the options when drawing begins. The tool remains active.
  const collapse = (event: PointerEvent) => {
    if (bar && !bar.contains(event.target as Node)) closeTray?.();
  };
  // The drawing handlers capture and consume events at the canvas parent.
  const doc = host.ownerDocument;
  doc.addEventListener('pointerdown', collapse, true);
  cleanup.add(() => doc.removeEventListener('pointerdown', collapse, true));
  // A delayed tool joins the existing toolbar without ending a gesture.
  function connect(pen?: CanvasInk, arrows?: CanvasLines) {
    ink = pen;
    lines = arrows;
    if (ink)
      ink.onToolChange = tool => {
        if (tool) lines?.exit();
        if (tool || active === 'eraser' || active === 'pen') render(tool);
      };
    if (lines)
      lines.onSelection = state => {
        if (state || active === 'arrow' || active === 'line')
          render(state?.tool, state);
      };
    if (active) render(active, selection);
  }
  connect(ink, lines);
  cleanup.add(() => {
    if (ink) ink.onToolChange = undefined;
    if (lines) lines.onSelection = undefined;
    bar?.remove();
  });
  return {connect, destroy: () => cleanup.dispose()};
}

function styleControls(
  app: App,
  row: HTMLElement,
  panel: HTMLElement,
  style: Pick<LineStyle, 'color' | 'width'>,
  change: (update: Partial<LineStyle>) => void,
  selection?: LineSelection,
) {
  const sep = () => row.createDiv({cls: 'cp-line-divider'});
  sep();
  // One inline tray per canvas. Replacing it keeps the tool row stationary.
  let open: HTMLElement | undefined;
  function closeTray() {
    if (!open) return;
    open.setAttribute('aria-expanded', 'false');
    open = undefined;
    panel.hidden = true;
    panel.empty();
  }
  function toggle(btn: HTMLElement, fill: () => void) {
    const close = btn === open;
    closeTray();
    if (close) return;
    open = btn;
    btn.setAttribute('aria-expanded', 'true');
    fill();
    panel.hidden = false;
  }
  const recent = new RecentColors(app);
  function palette() {
    const swatches = panel.createDiv({cls: 'cp-line-palette'});
    const select = (value: string) => {
      if (!swatches.isConnected) return;
      closeTray();
      if (value !== 'auto') recent.remember(value);
      change({color: value});
    };
    const swatch = (value: string) => {
      const el = swatches.createEl('button', {
        cls: 'cp-line-swatch',
        attr: {
          type: 'button',
          'aria-label': value === 'auto' ? label('随主题', 'Theme') : value,
          'aria-pressed': String(value === style.color),
        },
      });
      color(el, value);
      el.addEventListener('click', () => select(value));
    };
    ['auto', '1', '2', '3', '4', '5', '6'].forEach(swatch);
    const custom = swatches.createEl('input', {
      type: 'color',
      attr: {'aria-label': label('自定义颜色', 'Custom color')},
    });
    custom.value = style.color.startsWith('#') ? style.color : '#9780ed';
    custom.addEventListener('change', () => select(custom.value));
    const saved = recent.list().filter(c => c.startsWith('#'));
    if (saved.length) {
      swatches.createSpan({
        text: label('最近', 'Recent'),
        cls: 'cp-line-recent',
      });
      saved.forEach(swatch);
    }
  }
  const pick = iconButton(row, 'palette', label('颜色', 'Color'), () =>
    toggle(pick, palette),
  );
  color(pick, style.color);
  pick.addClass('cp-line-pick');
  pick.setAttribute('aria-expanded', 'false');
  function choices<K extends keyof LineStyle>(
    key: K,
    title: string,
    current: LineStyle[K],
    options: Option<LineStyle[K]>[],
  ) {
    const tray = panel.createDiv({cls: 'cp-draw-choices'});
    tray.dataset.lineOption = key;
    tray.createSpan({text: title, cls: 'cp-draw-caption'});
    for (const [value, name, symbol] of options) {
      const item = iconButton(tray, symbol, name, () => {
        closeTray();
        change({[key]: value});
      });
      item.dataset.drawValue = String(value);
      item.setAttribute('aria-pressed', String(value === current));
      if (key === 'width') inkIcon(item, 'M3 13 Q12 11 21 12', Number(value));
      if (value === 'dash')
        inkIcon(item, 'M2 12 L6 12 M10 12 L14 12 M18 12 L22 12', 2.5);
      if (value === 'bar') inkIcon(item, 'M3 12 L18 12 M18 5 L18 19');
      if (value === 'triangle' || value === 'dot')
        item.querySelector('svg')?.setAttribute('fill', 'currentColor');
    }
  }
  const width = iconButton(row, 'minus', label('粗细', 'Width'), () =>
    toggle(width, () => {
      choices(
        'width',
        label('粗细', 'Width'),
        style.width,
        (selection ? [1.5, 3, 5, 8] : [1.5, 2.5, 3, 5, 8]).map(n => [
          n,
          n + ' px',
          'minus',
        ]),
      );
    }),
  );
  width.dataset.lineOption = 'width';
  width.setAttribute('aria-expanded', 'false');
  inkIcon(width, 'M3 13 Q12 11 21 12', style.width);
  if (!selection) return closeTray;
  const {edit, style: line} = selection;
  const sketch = iconButton(
    row,
    'pencil-line',
    label('手绘质感', 'Hand-drawn stroke'),
    () => change({sketch: !line.sketch}),
  );
  inkIcon(sketch, roughPath);
  sketch.setAttribute('aria-pressed', String(line.sketch));
  const more = iconButton(row, 'ellipsis', label('更多', 'More'), () =>
    toggle(more, () => {
      choices('dash', label('线型', 'Pattern'), line.dash, [
        ['solid', label('实线', 'Solid'), 'minus'],
        ['dash', label('虚线', 'Dashed'), 'minus'],
        ['dot', label('点线', 'Dotted'), 'ellipsis'],
      ]);
      choices('start', label('起点', 'Start'), line.start, heads());
      choices('end', label('终点', 'End'), line.end, heads());
      const actions = panel.createDiv({cls: 'cp-draw-choices'});
      actions.createSpan({
        cls: 'cp-draw-caption',
        text: label('形状', 'Shape'),
      });
      const smooth = iconButton(
        actions,
        'spline',
        label('平滑曲线 / 折线', 'Smooth curve / polyline'),
        () => change({smooth: !line.smooth}),
      );
      smooth.setAttribute('aria-pressed', String(line.smooth));
      if (edit) {
        iconButton(
          actions,
          'move-horizontal',
          label('拉直', 'Straighten'),
          edit.straighten,
        );
        const precision = iconButton(
          actions,
          'pen-tool',
          label('精细调节', 'Fine adjustment'),
          edit.togglePrecision,
        );
        precision.setAttribute('aria-pressed', String(edit.precision));
        iconButton(
          actions,
          'copy-plus',
          label('创建副本', 'Duplicate'),
          edit.duplicate,
        );
        iconButton(actions, 'trash-2', label('删除', 'Delete'), edit.remove);
      }
    }),
  );
  more.dataset.lineOption = 'more';
  more.setAttribute('aria-expanded', 'false');
  return closeTray;
}
