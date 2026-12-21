import {
  MarkdownRenderChild,
  type Component,
  type Plugin,
  type TFile,
} from 'obsidian';
import {embedId} from './card-link-data';
import {directory} from './card-links';

// Obsidian skips the Canvas registry when the parent no longer exists.
// Scope the fallback to Markdown sections and Live Preview widgets, never
// observe whole windows or scan unrelated changes during a canvas drag.
type Mount = (el: HTMLElement, file: TFile, id: string) => Component;
const selector = '.internal-embed[src*=".canvas#^cp-" i]';

export function watchMissingEmbeds(plugin: Plugin, mount: Mount) {
  const {app} = plugin;
  const active = new Map<HTMLElement, () => void>();
  let stopped = false;
  function repair(el: HTMLElement) {
    if (stopped || active.has(el) || !el.hasClass('mod-empty-attachment'))
      return;
    const src = el.getAttribute('src') ?? '';
    const id = embedId(src.slice(src.indexOf('#')));
    if (!id) return;
    const address = directory(app).addresses.get(id);
    const file = address && app.vault.getFileByPath(address.path);
    if (!file) return;
    const content = Array.from(el.childNodes);
    el.empty();
    el.removeClass('mod-empty-attachment');
    const view = mount(el, file, id);
    view.load();
    active.set(el, () => {
      active.delete(el);
      view.unload();
      if (el.getAttribute('src') === src && !el.childNodes.length) {
        el.addClass('mod-empty-attachment');
        el.append(...content);
      }
    });
  }
  plugin.register(() => {
    stopped = true;
    for (const release of active.values()) release();
  });
  plugin.registerMarkdownPostProcessor((section, ctx) => {
    for (const el of Array.from(
      section.querySelectorAll<HTMLElement>(selector),
    )) {
      const child = new MarkdownRenderChild(el);
      ctx.addChild(child);
      child.register(() => active.get(el)?.());
      // The host can finish resolving a file after this section is built.
      if (!el.hasClass('is-loaded')) {
        const observer = new el.ownerDocument.defaultView!.MutationObserver(
          () => {
            if (!el.hasClass('is-loaded')) return;
            observer.disconnect();
            repair(el);
          },
        );
        observer.observe(el, {attributes: true, attributeFilter: ['class']});
        child.register(() => observer.disconnect());
      } else repair(el);
    }
  });
  void import('@codemirror/view')
    .then(({ViewPlugin}) => {
      if (stopped) return;
      plugin.registerEditorExtension(
        ViewPlugin.define(view => {
          const widgets = new Set<HTMLElement>();
          const update = () => {
            for (const el of widgets) {
              if (
                view.contentDOM.contains(el) &&
                el.querySelector(':scope > .canvas-lod-embedded')
              )
                continue;
              active.get(el)?.();
              widgets.delete(el);
            }
            for (const el of Array.from(
              view.contentDOM.getElementsByClassName('mod-empty-attachment'),
            )) {
              if (!el.matches(selector)) continue;
              repair(el as HTMLElement);
              if (active.has(el as HTMLElement)) widgets.add(el as HTMLElement);
            }
          };
          update();
          return {
            docViewUpdate: update,
            destroy() {
              for (const el of widgets) active.get(el)?.();
            },
          };
        }),
      );
    })
    .catch(() => {
      /* Reading view remains available without CodeMirror. */
    });
}
