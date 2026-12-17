import {detectCode, MAX_CODE, tokenizeCode} from './code-language';
import {attempt} from './lifecycle';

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
  const doc = code.ownerDocument;
  const body = doc.createDocumentFragment();
  let at = 0;
  for (const token of tokens) {
    if (at < token.from) body.append(text.slice(at, token.from));
    const part = doc.createElement('span');
    part.className = 'canvas-lod-code-' + token.kind;
    part.textContent = text.slice(token.from, token.to);
    body.append(part);
    at = token.to;
  }
  body.append(text.slice(at));
  code.dataset.cifCode = lang;
  code.replaceChildren(body);
}

export function installCodePreview(host: HTMLElement) {
  const win = host.ownerDocument.defaultView!;
  const visible = new win.IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const el = entry.target as HTMLElement;
      visible.unobserve(el);
      if (host.contains(el) && el.matches(plain))
        attempt('code preview', () => paint(el));
    }
  });
  const scan = (el: Element, added: boolean) => {
    const include = (code: Element) => {
      if (added && !code.matches(decorated)) visible.observe(code);
      else visible.unobserve(code);
    };
    if (el.matches(plain)) include(el);
    else if (el.childElementCount)
      for (const child of Array.from(el.querySelectorAll(plain)))
        include(child);
  };
  const changes = new win.MutationObserver(records => {
    for (const r of records) {
      const parent = r.target as Element;
      if (parent.matches(decorated) || parent.closest('.cm-editor')) continue;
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
    for (const code of Array.from(
      host.querySelectorAll<HTMLElement>(decorated),
    )) {
      delete code.dataset.cifCode;
      if (code.querySelector('[class^="canvas-lod-code-"]'))
        code.replaceChildren(code.textContent ?? '');
    }
  };
}
