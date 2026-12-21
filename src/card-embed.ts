import {
  Component,
  MarkdownRenderer,
  setIcon,
  type App,
  type EventRef,
  type Plugin,
  type TFile,
} from 'obsidian';
import type {AllCanvasNodeData} from 'obsidian/canvas';
import {directory} from './card-links';
import {embedId} from './card-link-data';
import {paintTable} from './card-tables';
import {sameHeaders, tableLines} from './table-headers';
import {watchMissingEmbeds} from './missing-embeds';
import {excerpt, liveCards, type Lookup} from './card-embed-data';
import {PreviewFiles} from './nested-preview-files';
import type {NestedBoard} from './nested-board';
import {attempt} from './lifecycle';
import {label} from './language';
import {iconButton} from './tool-button';
import {installCodePreview} from './code-preview';

type OpenCard = (params: Record<string, string>, newTab?: boolean) => void;
type Creator = (
  ctx: {containerEl: HTMLElement},
  file: TFile,
  subpath?: string,
) => Component;

// Obsidian can keep the same rendered note alive across a plugin reload.
// Keep this small host component, but release the entire renderer on disable.
type Mount = (el: HTMLElement, file: TFile, id: string) => Component;
const eventName = 'canvas-lod:embed-renderer';
declare module 'obsidian' {
  interface Workspace {
    on(name: typeof eventName, callback: (mount?: Mount) => void): EventRef;
  }
}

class EmbedSlot extends Component {
  private viewer?: Component;
  constructor(
    app: App,
    readonly containerEl: HTMLElement,
    readonly file: TFile,
    id: string,
    initial: Mount,
  ) {
    super();
    const attach = (mount?: Mount) => {
      if (this.viewer) this.removeChild(this.viewer);
      this.viewer = undefined;
      containerEl.empty();
      if (mount) this.viewer = this.addChild(mount(containerEl, file, id));
      else containerEl.setText(file.path);
    };
    this.registerEvent(app.workspace.on(eventName, attach));
    attach(initial);
  }

  loadFile() {
    return Promise.resolve();
  }
}

const currentSources = new WeakMap<App, Sources>();

// A vault notification may precede Canvas importing an external edit.
// Refresh again after import, using the existing shared import hook.
export function refreshCardEmbeds(app: App, path?: string) {
  if (path) currentSources.get(app)?.files.invalidate(path);
}

type Display = (card?: AllCanvasNodeData) => void;

class Sources {
  private readonly unresolved = new Map<string, Set<Display>>();
  readonly files = new PreviewFiles<Lookup>(path => this.read(path));

  constructor(
    readonly app: App,
    readonly open: OpenCard,
  ) {}

  private async read(path: string) {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return;
    if (!this.unresolved.has(path)) {
      for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
        const board = (leaf.view as {canvas?: NestedBoard}).canvas;
        if (board?.view.file !== file || !board.nodes?.get) continue;
        // An open canvas already has the native node map. If this device has
        // no address yet, a single shared disk read locates imported embeds.
        return liveCards(node => board.nodes.get(node)?.getData());
      }
    }
    return directory(this.app).saved.get(file);
  }

  invalidate(path: string) {
    this.files.invalidate(path);
  }

  // An embed copied from another device has no entry in our local address
  // book. Only the first successful lookup needs to search the saved file.
  watch(path: string, id: string, node: string | undefined, show: Display) {
    if (!node) {
      let pending = this.unresolved.get(path);
      if (!pending) this.unresolved.set(path, (pending = new Set()));
      pending.add(show);
    }
    const forget = () => {
      const pending = this.unresolved.get(path);
      if (pending?.delete(show) && pending.size === 0)
        this.unresolved.delete(path);
    };
    const release = this.files.watch(path, false, lookup => {
      const card = lookup?.(id, node);
      if (!node && card) {
        node = card.id;
        forget();
      }
      show(card);
    });
    return () => {
      release();
      forget();
    };
  }
}

class CardEmbed extends Component {
  private path = '';
  private node?: string;
  private resolved?: string;
  private visible = false;
  private stop?: () => void;
  private last?: ReturnType<typeof excerpt>;
  private lastPath?: string;
  private rendered?: Component;
  private folded = false;
  private readonly frame: HTMLElement;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private readonly source: HTMLElement;
  private readonly fold: HTMLButtonElement;

  constructor(
    private readonly sources: Sources,
    readonly containerEl: HTMLElement,
    readonly file: TFile,
    private readonly id: string,
  ) {
    super();
    this.frame = containerEl.createDiv({cls: 'canvas-lod-embedded'});
    const header = this.frame.createDiv({cls: 'canvas-lod-embedded-head'});
    this.fold = iconButton(header, 'chevron-down', undefined, () => {
      this.folded = !this.folded;
      this.display();
    });
    this.title = header.createSpan({cls: 'canvas-lod-embedded-title'});
    const go = () => this.jump();
    iconButton(
      header,
      'arrow-up-right',
      label('打开原卡片', 'Open original card'),
      go,
    );
    this.body = this.frame.createDiv({
      cls: 'canvas-lod-embedded-body markdown-rendered',
    });
    // Task list clicks inside a rendered quote must not edit the host note.
    this.body.addEventListener(
      'click',
      e => {
        if ((e.target as Element).closest?.('.task-list-item-checkbox')) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true,
    );
    const footer = this.frame.createEl('button', {
      cls: 'canvas-lod-embedded-source',
      attr: {type: 'button'},
    });
    setIcon(footer.createSpan(), 'layout-dashboard');
    this.source = footer.createSpan();
    footer.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
    footer.addEventListener('click', e => {
      e.stopPropagation();
      go();
    });
    this.title.setText(file.basename);
    this.source.setText(file.path);
    this.display();
  }

  // Check ancestry only after insertion so a self-reference stays a link.
  onload() {
    this.register(
      directory(this.sources.app).addresses.watch(this.id, () =>
        this.subscribe(),
      ),
    );
    const win = this.containerEl.ownerDocument.defaultView!;
    const observer = new win.IntersectionObserver(entries => {
      const visible = entries[entries.length - 1]?.isIntersecting;
      if (visible === this.visible) return;
      this.visible = visible;
      if (!visible) {
        this.unsubscribe();
        return;
      }
      if (this.containerEl.closest('.canvas-lod-embedded')) {
        this.fold.hidden = true;
        this.body.hidden = true;
        observer.disconnect();
        this.visible = false;
        return;
      }
      this.subscribe();
    });
    observer.observe(this.frame);
    this.register(() => observer.disconnect());
  }

  onunload() {
    this.visible = false;

    this.unsubscribe();
    this.rendered = undefined;
    this.frame.remove();
  }

  private unsubscribe() {
    this.stop?.();
    this.stop = undefined;
  }

  subscribe() {
    if (!this.visible) return;
    const state = directory(this.sources.app);
    const address = state.addresses.get(this.id);
    const path = address?.path ?? this.file.path;
    if (this.stop && path === this.path && this.node === address?.node) return;
    this.unsubscribe();
    if (path !== this.path) this.resolved = undefined;
    this.path = path;
    this.node = address?.node;
    this.stop = this.sources.watch(
      path,
      this.id,
      this.node ?? this.resolved,
      card => {
        if (card) {
          this.show(card);
          if (!address) state.addresses.set(this.id, {path, node: card.id});
          return;
        }
        const handle = this.stop;
        void state
          .resolve(this.id, this.file.path)
          .then(match => {
            if (handle === this.stop && match.path === path) this.show();
          })
          .catch(() => {
            if (handle === this.stop) this.show();
          });
      },
    );
  }

  private jump() {
    const {app, open} = this.sources;
    open({
      vault: app.vault.getName(),
      id: this.id,
      path: this.path || this.file.path,
      node: this.node ?? this.resolved ?? '',
    });
  }

  private display() {
    this.fold.setAttribute('aria-expanded', String(!this.folded));
    this.fold.ariaLabel = this.folded
      ? label('展开卡片', 'Expand card')
      : label('折叠卡片', 'Collapse card');
    this.body.hidden = this.folded;
    this.renderBody();
  }

  private show(card?: AllCanvasNodeData) {
    if (card) this.resolved = card.id;
    const data = card && excerpt(card);
    if (
      this.path === this.lastPath &&
      data?.color === this.last?.color &&
      data?.title === this.last?.title &&
      data?.markdown === this.last?.markdown &&
      sameHeaders(data?.headers ?? [], this.last?.headers ?? [])
    )
      return;
    const replaceBody =
      this.lastPath !== this.path || data?.markdown !== this.last?.markdown;
    this.lastPath = this.path;
    this.last = data;
    if (replaceBody && this.rendered) {
      this.removeChild(this.rendered);
      this.rendered = undefined;
      this.body.empty();
    }
    this.source.setText(
      this.path
        .replace(/\.canvas$/i, '')
        .split('/')
        .join('  ›  '),
    );
    this.title.setText(
      data
        ? data.title || this.path.split('/').pop()!.slice(0, -7)
        : label('找不到原卡片', 'Card unavailable'),
    );
    this.fold.hidden = !data?.markdown;
    this.frame.className = 'canvas-lod-embedded';
    this.frame.style.removeProperty('--cp-embed-color');
    if (data?.color) {
      if (data.color.startsWith('#'))
        this.frame.style.setProperty('--cp-embed-color', data.color);
      else
        this.frame.classList.add(
          'mod-canvas-color-' + data.color,
          'canvas-lod-embedded-preset',
        );
    }
    if (!replaceBody) this.paint();
    this.renderBody();
  }

  private paint() {
    const surface = this.body.firstElementChild;
    if (!surface || !this.last) return;
    const tables = Array.from(
      surface.querySelectorAll<HTMLElement>('table'),
    ).filter(
      t =>
        t.closest('.canvas-lod-embedded') === this.frame &&
        t.closest('.internal-embed') === this.frame.closest('.internal-embed'),
    );
    if (!tables.length) return;
    const lines = tableLines(this.last.markdown);
    const headers = new Map(this.last.headers?.map(h => [h.line, h]));
    tables.forEach((t, i) =>
      paintTable(
        t,
        lines.length === tables.length ? headers.get(lines[i]) : undefined,
      ),
    );
  }

  // Keep heading, color and source current while folded. Only the latest
  // body is needed on expansion. A title-only edit preserves diagrams.
  private renderBody() {
    const data = this.last;
    if (this.folded || this.rendered || !data?.markdown) return;
    const part = this.addChild(new Component());
    this.rendered = part;
    // Isolate asynchronous Markdown work. A late render may only write
    // into its detached element, never over a more recent edit.
    const surface = this.body.createDiv();
    if (!this.frame.closest('.canvas-node'))
      part.register(installCodePreview(surface, true));
    void MarkdownRenderer.render(
      this.sources.app,
      data.markdown,
      surface,
      this.path,
      part,
    )
      .then(() => {
        if (this.rendered === part && this.last?.headers?.length) this.paint();
      })
      .catch(() => {
        if (this.rendered === part) surface.setText(data.markdown);
      });
  }
}

// Keep the private host API in one place. Delegate ordinary canvas embeds
// unchanged and restore the original factory only while we still own it.
export function installCardEmbeds(plugin: Plugin, open: OpenCard) {
  const {app} = plugin;
  const registry = (
    app as {embedRegistry?: {embedByExtension?: {canvas?: Creator}}}
  ).embedRegistry?.embedByExtension;
  const native = registry?.canvas;
  if (!registry || typeof native !== 'function') return false;
  const sources = new Sources(app, open);
  const mount: Mount = (el, file, id) => new CardEmbed(sources, el, file, id);
  let active = true;
  const create: Creator = function (this: unknown, ctx, file, subpath) {
    const id = active && embedId(subpath);
    if (id && ctx?.containerEl) {
      const item = attempt(
        'embed card',
        () => new EmbedSlot(app, ctx.containerEl, file, id, mount),
      );
      if (item) return item;
    }
    return native.call(this, ctx, file, subpath);
  };
  registry.canvas = create;
  currentSources.set(app, sources);
  plugin.register(() => {
    active = false;
    currentSources.delete(app);
    if (registry.canvas === create) registry.canvas = native;
    app.workspace.trigger(eventName);
  });
  app.workspace.trigger(eventName, mount);
  watchMissingEmbeds(
    plugin,
    (el, file, id) => new CardEmbed(sources, el, file, id),
  );
  const changed = (file: {path: string}) => sources.invalidate(file.path);
  plugin.registerEvent(app.vault.on('modify', changed));
  plugin.registerEvent(app.vault.on('delete', changed));
  plugin.registerEvent(app.vault.on('create', changed));
  plugin.registerEvent(
    app.vault.on('rename', (file, old) => {
      sources.invalidate(old);
      changed(file);
    }),
  );
  return true;
}

// Unselected Canvas cards put a drag surface above their Markdown. Forward
// only clicks on our controls. Never change hit testing on the rest of a card.
export function embedControls(layer: HTMLElement) {
  let pressed: HTMLButtonElement | undefined;
  function under(event: MouseEvent) {
    const target = event.target as Element;
    if (!target.classList?.contains('canvas-node-content-blocker')) return;
    const card = target.closest('.canvas-node');
    if (!card?.querySelector('.canvas-lod-embedded')) return;
    const stack = layer.ownerDocument.elementsFromPoint(
      event.clientX,
      event.clientY,
    );
    for (const el of stack) {
      const button = el.closest<HTMLButtonElement>(
        '.canvas-lod-embedded-head > button,button.canvas-lod-embedded-source',
      );
      if (button && button.closest('.canvas-node') === card) return button;
    }
    return;
  }
  function down(event: PointerEvent) {
    pressed = undefined;
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      layer.closest('.canvas-lod-inking')
    )
      return;
    pressed = under(event);
    if (pressed) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  function click(event: MouseEvent) {
    const button = pressed;
    pressed = undefined;
    if (!button || !button.isConnected || under(event) !== button) return;
    event.preventDefault();
    event.stopPropagation();
    button.click();
  }
  layer.addEventListener('pointerdown', down, true);
  layer.addEventListener('click', click, true);
  return () => {
    layer.removeEventListener('pointerdown', down, true);
    layer.removeEventListener('click', click, true);
  };
}
