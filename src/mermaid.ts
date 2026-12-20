import {Cleanup} from './lifecycle';

// Pele serializes inline classDef paints as CSSOM rgb(). Only reinterpret
// opaque pastel backgrounds. Keep saturated, dark, transparent and dynamic
// paints exactly as authored, including their text and border colors.
function hueGroup(fill: string, pastel: boolean): string | undefined {
  const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(fill);
  if (!match) return;
  const [r, g, b] = match.slice(1).map(Number);
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const range = high - low;
  if (high > 255 || range < 12 || (pastel && (high < 200 || low < 145))) return;

  const sector =
    high === r
      ? (g - b) / range
      : high === g
        ? (b - r) / range + 2
        : (r - g) / range + 4;
  const hue = (sector * 60 + 360) % 360;
  if (hue < 18 || hue >= 345) return 'rose';
  if (hue < 38) return 'peach';
  if (hue < 70) return 'honey';
  if (hue < 108) return 'lime';
  if (hue < 165) return 'mint';
  if (hue < 192) return 'aqua';
  if (hue < 250) return 'blue';
  if (hue < 293) return 'violet';
  return 'pink';
}

/** Preserve explicit contrasting borders and text as a unit with the fill.
 * Otherwise two roles sharing a background could become indistinguishable. */
export function pastelTone(fill: string, accents: string[] = []) {
  const tone = hueGroup(fill, true);
  if (!tone) return;
  for (const accent of accents) {
    if (accent && hueGroup(accent, false) !== tone) return;
  }
  return tone;
}

// Resolve L_<from>_<to>_<index> without splitting IDs containing underscores.
// Leave ambiguous and nonstandard edge IDs in the renderer's neutral color.
export function edgeTone(id: string, nodes: ReadonlyMap<string, string>) {
  const pair = /^L_(.+)_\d+$/.exec(id)?.[1];
  if (!pair) return;
  let result: string | undefined;
  for (let i = pair.indexOf('_'); i >= 0; i = pair.indexOf('_', i + 1)) {
    if (!nodes.has(pair.slice(0, i))) continue;
    const target = nodes.get(pair.slice(i + 1));
    if (target === undefined) continue;
    if (!target || result) return;
    result = target;
  }
  return result;
}

type Point = {x: number; y: number};

// Sample a quadratic at each corner. Preserve all four tips so the
// renderer's existing arrow endpoints still meet the decision node.
export function roundedDiamond(points: readonly Point[]) {
  if (points.length !== 4) return;
  const cx = (points[0].x + points[2].x) / 2;
  const cy = (points[1].y + points[3].y) / 2;
  const result: string[] = [];
  // Limit rounding on large nodes so oblique arrowheads stay visible.
  const radius = Math.max(
    ...points.map(p => Math.abs(p.x - cx) + Math.abs(p.y - cy)),
  );
  if (!Number.isFinite(radius) || radius === 0) return;
  const fraction = Math.min(0.124, 7 / radius);
  const scale = 1 / (1 - fraction / 2);
  for (let i = 0; i < 4; i++) {
    const p = points[i];
    const a = points[(i + 3) % 4];
    const b = points[(i + 1) % 4];
    for (let step = 0; step <= 6; step++) {
      const t = step / 6;
      const axis = (k: 'x' | 'y', center: number) => {
        const v =
          p[k] +
          fraction * ((1 - t) ** 2 * (a[k] - p[k]) + t * t * (b[k] - p[k]));
        return (center + (v - center) * scale).toFixed(2);
      };
      result.push(axis('x', cx) + ',' + axis('y', cy));
    }
  }
  return result.join(' ');
}

function setTemporary(
  cleanup: Cleanup,
  el: Element,
  key: string,
  value: string,
) {
  const original = el.getAttribute(key);
  el.setAttribute(key, value);
  cleanup.add(() => {
    if (el.getAttribute(key) !== value) return;
    if (original === null) el.removeAttribute(key);
    else el.setAttribute(key, original);
  });
}

function clearPaint(cleanup: Cleanup, el: SVGElement, keys: string[]) {
  const original = el.getAttribute('style');
  if (!original) return;
  for (const key of keys) el.style.removeProperty(key);
  const applied = el.getAttribute('style');
  if (applied !== original)
    cleanup.add(() => {
      if (el.getAttribute('style') === applied)
        el.setAttribute('style', original);
    });
}

function nodeTone(node: Element, cleanup: Cleanup) {
  const shape = node.querySelector<SVGElement>(':scope > [fill="var(--_s)"]');
  if (!shape) return;
  const fill = shape.style.fill;
  if (fill) {
    const labels = Array.from(node.querySelectorAll<SVGElement>('.pele-label'));
    const tone = pastelTone(fill, [
      shape.style.stroke,
      ...labels.map(label => label.style.fill),
    ]);
    if (!tone) return;
    clearPaint(cleanup, shape, ['fill', 'stroke']);
    for (const label of labels) clearPaint(cleanup, label, ['fill']);
    return tone;
  }
  if (
    node.matches(
      '.pele-shape-stadium, .pele-shape-circle, .pele-shape-dbl-circ',
    )
  )
    return 'mint';
  if (node.matches('.pele-shape-diam, .pele-shape-hex')) return 'honey';
  if (node.matches('.pele-shape-cyl, .pele-shape-lin-cyl, .pele-shape-h-cyl'))
    return 'blue';
  return 'violet';
}

/** Leave 8 viewBox units on each side, regardless of Canvas zoom. */
export function fittedWidth(width: number, text: number) {
  const available = width - 16;
  if (
    Number.isFinite(available) &&
    available > 0 &&
    Number.isFinite(text) &&
    text > available
  )
    return available;
  return undefined;
}

function fitLabels(nodes: SVGGElement[], cleanup: Cleanup) {
  const changes = new Map<SVGTextElement, number>();
  // Read geometry before any writes. Keep native wrapping for multiline labels.
  for (const node of nodes) {
    if (!node.classList.contains('pele-shape-rect')) continue;
    const text = node.querySelector<SVGTextElement>(':scope > text.pele-label');
    if (
      !text ||
      text.childElementCount ||
      text.hasAttribute('textLength') ||
      (text.textContent?.length ?? 0) < 16
    )
      continue;
    const rect = node.querySelector('rect');
    if (!rect || typeof text.getComputedTextLength !== 'function') continue;
    const width = fittedWidth(
      Number(rect.getAttribute('width')),
      text.getComputedTextLength(),
    );
    if (width) changes.set(text, width);
  }
  for (const [text, width] of changes) {
    setTemporary(cleanup, text, 'lengthAdjust', 'spacingAndGlyphs');
    setTemporary(cleanup, text, 'textLength', String(width));
  }
}

// Recognize classic Mermaid independently of Pele. Only change default
// shapes. Keep custom classes, explicit paints and unknown diagrams native.
export const flowchartSelector =
  'svg.pele-flowchart,svg.flowchart,svg[aria-roledescription^="flowchart"]';
function classicFlowchart(svg: Element, cleanup: Cleanup) {
  for (const group of Array.from(svg.querySelectorAll('g.node'))) {
    if (Array.from(group.classList).some(c => c !== 'node' && c !== 'default'))
      continue;
    const shape = group.querySelector<SVGElement>(
      ':scope > :is(rect,polygon,circle,ellipse)',
    );
    if (
      !shape ||
      shape.hasAttribute('fill') ||
      shape.hasAttribute('stroke') ||
      shape.style.fill ||
      shape.style.stroke ||
      group.hasAttribute('style')
    )
      continue;
    const tag = shape.localName;
    const tone =
      tag === 'polygon' ? 'honey' : tag === 'rect' ? 'violet' : 'mint';
    setTemporary(cleanup, group, 'data-cif-tone', tone);
    const style = shape.getAttribute('style') ?? '';
    setTemporary(
      cleanup,
      shape,
      'style',
      style +
        ';fill:var(--cif-tint);stroke:var(--cif-outline);stroke-width:1.9;stroke-linejoin:round',
    );
  }
}

// Only the rendered SVG is decorated. Never touch Markdown or canvas data.
export function decorateFlowchart(svg: Element) {
  const cleanup = new Cleanup();
  const tones = new Map<string, string>();
  try {
    const nodes = Array.from(svg.querySelectorAll<SVGGElement>('.pele-node'));
    if (!nodes.length) classicFlowchart(svg, cleanup);
    fitLabels(nodes, cleanup);
    for (const node of nodes) {
      const tone = nodeTone(node, cleanup);
      if (node.dataset.id) tones.set(node.dataset.id, tone ?? '');
      if (!tone) continue;
      setTemporary(cleanup, node, 'data-cif-tone', tone);
      if (node.classList.contains('pele-shape-diam')) {
        const diamond = node.querySelector('polygon');
        if (!diamond) continue;
        const rounded = roundedDiamond(Array.from(diamond.points));
        if (rounded) setTemporary(cleanup, diamond, 'points', rounded);
      }
    }
    for (const edge of Array.from(
      svg.querySelectorAll<SVGGElement>('.pele-edge, .pele-edge-label'),
    )) {
      if (edge.style.stroke) continue;
      const tone = edgeTone(edge.dataset.id ?? '', tones);
      if (tone) setTemporary(cleanup, edge, 'data-cif-tone', tone);
    }
    return () => cleanup.dispose();
  } catch (err) {
    cleanup.dispose();
    throw err;
  }
}
