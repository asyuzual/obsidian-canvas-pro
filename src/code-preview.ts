import {detectCode, MAX_CODE, tokenizeCode} from './code-language';
import {attempt} from './lifecycle';
import {decorateFlowchart, flowchartSelector} from './mermaid';

// Reading view: operate only on unlabelled, plain code inside a visible
// card or a locked margin note. Preserve code.textContent for copy / export.
const plain = 'pre:not([class*="language-"]) > code:not([class*="language-"])';
const decorated = 'code[data-cif-code]';

function paint(code: HTMLElement) {
  if (
    code.childElementCount ||
    code.dataset.cifCode ||
    !code.closest('.markdown-preview-view') ||
    !code.closest('.canvas-node, .canvas-lod-margin-editor') ||
    code.closest('.cm-editor')
  )
    return;
  const text = code.textContent;
  if (!text || text.length > MAX_CODE + 1) return;
  const source = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lang = detectCode(source);
  if (lang === 'text') return;
  const tokens = tokenizeCode(source, lang);
  if (!tokens.length) return;
  const body = code.ownerDocument.adoptNode(createFragment());
  let at = 0;
  for (const token of tokens) {
    if (at < token.from) body.append(text.slice(at, token.from));
    body.createSpan({
      cls: 'canvas-lod-code-' + token.kind,
      text: text.slice(token.from, token.to),
    });
    at = token.to;
  }
  body.append(text.slice(at));
  code.dataset.cifCode = lang;
  code.replaceChildren(body);
}

const chart = flowchartSelector;

// Share one visibility/DOM observer with code highlighting. Live Preview
// handles its own code blocks, so only look for diagrams there.
export function installCodePreview(host: HTMLElement, diagramsOnly = false) {
  const selector = diagramsOnly ? chart : plain + ', ' + chart;
  const charts = new WeakMap<Element, () => void>();
  const win = host.ownerDocument.defaultView!;
  const visible = new win.IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const el = entry.target;
      visible.unobserve(el);
      if (!host.contains(el)) continue;
      if (
        el.matches(chart) &&
        !charts.has(el) &&
        el
          .closest('.mermaid')
          ?.closest(
            '.canvas-lod-typography .canvas-node, html.canvas-lod-sized .mod-inside-iframe, .canvas-lod-margin-editor, .canvas-lod-embedded',
          )
      ) {
        const undo = attempt('Mermaid flowchart', () => decorateFlowchart(el));
        if (undo) charts.set(el, undo);
      } else if (!diagramsOnly && el.matches(plain))
        attempt('code preview', () => paint(el as HTMLElement));
    }
  });
  const scan = (el: Element, added: boolean) => {
    const include = (code: Element) => {
      if (added) {
        if (!code.matches(decorated) && !charts.has(code))
          visible.observe(code);
      } else {
        visible.unobserve(code);
        charts.get(code)?.();
        charts.delete(code);
      }
    };
    if (el.matches(selector)) include(el);
    else if (el.childElementCount)
      for (const child of Array.from(el.querySelectorAll(selector)))
        include(child);
  };
  const changes = new win.MutationObserver(records => {
    for (const r of records) {
      const parent = r.target as Element;
      if (
        parent.matches(decorated) ||
        (!diagramsOnly && parent.closest('.cm-editor'))
      )
        continue;
      for (const n of Array.from(r.removedNodes))
        if (n.nodeType === 1) scan(n as Element, false);
      for (const n of Array.from(r.addedNodes))
        if (n.nodeType === 1) scan(n as Element, true);
    }
  });
  changes.observe(host, {childList: true, subtree: true});
  scan(host, true);
  return () => {
    changes.disconnect();
    visible.disconnect();
    for (const svg of Array.from(host.querySelectorAll(chart)))
      charts.get(svg)?.();
    if (diagramsOnly) return;
    for (const code of Array.from(
      host.querySelectorAll<HTMLElement>(decorated),
    )) {
      delete code.dataset.cifCode;
      if (code.querySelector('[class^="canvas-lod-code-"]'))
        code.replaceChildren(code.textContent ?? '');
    }
  };
}
