import {Notice, setIcon} from 'obsidian';
import type {TFile, View, WorkspaceLeaf} from 'obsidian';
import {label} from './language';
import {canvasFile, NestedHistory, restoreVisit} from './nested-history';
import type {Visit} from './nested-history';

interface Display {
  wrapper: HTMLElement;
  bar?: HTMLElement;
  key?: string;
}

export class NestedNavigation {
  private readonly routes = new WeakMap<WorkspaceLeaf, NestedHistory>();
  private readonly displays = new Map<View, Display>();
  private stopped = false;

  private route(view: View) {
    const {leaf} = view;
    let route = this.routes.get(leaf);
    if (!route) {
      route = new NestedHistory();
      this.routes.set(leaf, route);
    }
    return route;
  }

  sync(view: View, wrapper: HTMLElement) {
    if (this.stopped || view.leaf.view !== view) return;
    let display = this.displays.get(view);
    if (display?.wrapper !== wrapper) {
      this.detach(view);
      display = {wrapper};
      this.displays.set(view, display);
    }
    const file = canvasFile(view);
    const route = this.route(view);
    if (!file || route.opening) return;
    const ancestor = route.sync(file);
    if (ancestor) this.restore(view, ancestor);
    const {parents} = route;
    const key = JSON.stringify([...parents.map(p => p.file.path), file.path]);
    if (display.key === key && display.bar?.parentElement === wrapper) return;
    display.bar?.remove();
    display.key = key;
    display.bar = parents.length
      ? this.crumbs(view, wrapper, parents, file)
      : undefined;
  }

  detach(view: View) {
    this.displays.get(view)?.bar?.remove();
    this.displays.delete(view);
  }

  destroy() {
    this.stopped = true;
    for (const view of this.displays.keys()) this.detach(view);
  }

  canBack(view: View) {
    const route = this.routes.get(view.leaf);
    return !this.stopped && !route?.opening && !!route?.parents.length;
  }

  async back(view: View) {
    const parents = this.route(view).parents;
    const previous = parents[parents.length - 1];
    if (previous) await this.navigate(view, previous.file, previous);
  }

  open(view: View, file: TFile) {
    return this.navigate(view, file);
  }

  private async navigate(view: View, file: TFile, target?: Visit) {
    if (this.stopped) return;
    const leaf = view.leaf;
    try {
      const visit = await this.route(view).navigate(view, file, target);
      if (visit && !this.stopped) this.restore(leaf.view, visit);
    } catch (error) {
      console.warn('[canvas-lod] Open canvas', error);
      if (!this.stopped)
        new Notice(label('无法打开画布 ', 'Cannot open canvas ') + file.path);
    }
    const current = leaf.view;
    const display = this.displays.get(current);
    if (display) this.sync(current, display.wrapper);
  }

  private restore(view: View, visit: Visit) {
    if (restoreVisit(view, visit) === false)
      new Notice(
        label(
          '已返回画布，当前版本无法还原视口。',
          'Returned to the canvas. Viewport restoration is unavailable.',
        ),
      );
  }

  private crumbs(
    view: View,
    wrapper: HTMLElement,
    parents: Visit[],
    file: TFile,
  ) {
    const bar = wrapper.ownerDocument.createElement('nav');
    bar.className = 'canvas-lod-crumbs';
    bar.setAttribute('aria-label', label('画布访问路径', 'Canvas history'));
    const back = bar.createEl('button', {attr: {type: 'button'}});
    back.title = label('返回上一个画布', 'Back to previous canvas');
    back.setAttribute('aria-label', back.title);
    setIcon(back, 'arrow-left');
    back.addEventListener('click', () => void this.back(view));
    for (const visit of parents) {
      const link = bar.createEl('button', {
        text: visit.file.basename,
        attr: {type: 'button', title: visit.file.path},
      });
      link.addEventListener(
        'click',
        () => void this.navigate(view, visit.file, visit),
      );
      bar.createSpan({text: '›', attr: {'aria-hidden': 'true'}});
    }
    bar.createSpan({
      text: file.basename,
      attr: {'aria-current': 'page', title: file.path},
    });
    for (const type of [
      'pointerdown',
      'mousedown',
      'click',
      'dblclick',
      'wheel',
    ])
      bar.addEventListener(type, e => e.stopPropagation());
    wrapper.appendChild(bar);
    bar.scrollLeft = bar.scrollWidth;
    return bar;
  }
}
