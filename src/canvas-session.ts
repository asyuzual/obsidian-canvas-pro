import type {App, FileView, View} from 'obsidian';
import {CanvasDrawings, supportsDrawing} from './canvas-drawing';
import {CanvasInk, supportsInk} from './canvas-ink';
import {installEdgeDisplay} from './edge-display';
import {label} from './language';
import {attempt, Features} from './lifecycle';
import {isNativeCanvas, keepNativeContent} from './native-zoom';
import {CardTypography} from './reading-size';

export function canvasOf(view: View) {
  return attempt('canvas', () => (view as View & {canvas?: unknown}).canvas);
}

/** A view may survive replacement of its board or DOM. Capture identity
 * separately from capability checks, so a broken getter only affects its user. */
export function getHost(view: View) {
  const canvas = canvasOf(view);
  const board = canvas as
    | {
        canvasEl?: HTMLElement;
        wrapperEl?: HTMLElement;
        cardMenuEl?: HTMLElement;
      }
    | undefined;
  const layer =
    attempt('canvas layer', () =>
      view.containerEl.querySelector<HTMLElement>('.canvas'),
    ) ?? attempt('canvasEl', () => board?.canvasEl);
  const wrapper = attempt('wrapperEl', () => board?.wrapperEl);
  const menu = attempt('cardMenuEl', () => board?.cardMenuEl);
  return {canvas, layer, wrapper, menu};
}

type Host = ReturnType<typeof getHost>;

export class CanvasSession extends Features {
  ink?: CanvasInk;
  drawings?: CanvasDrawings;
  typography?: CardTypography;

  constructor(
    app: App,
    view: View,
    private readonly host: Host,
  ) {
    super();
    const {canvas, layer} = host;
    this.mount(label('等比缩放', 'Zoom'), () =>
      isNativeCanvas(canvas) ? keepNativeContent(canvas) : null,
    );
    this.mount(label('连线', 'Edges'), () =>
      layer ? installEdgeDisplay(layer) : null,
    );
    this.mount(label('排版', 'Typography'), () => {
      if (!layer) return null;
      this.typography = new CardTypography(layer);
      return this.typography;
    });
    this.mount(label('批注', 'Ink'), () => {
      if (!supportsInk(canvas)) return null;
      this.ink = new CanvasInk(canvas);
      return this.ink;
    });
    this.mount(label('绘图入口', 'Drawing controls'), () => {
      if (!supportsDrawing(canvas)) return null;
      this.drawings = new CanvasDrawings(app, view as FileView, canvas);
      return this.drawings;
    });
  }

  matches({canvas, layer, wrapper, menu}: Host) {
    const previous = this.host;
    return (
      canvas === previous.canvas &&
      layer === previous.layer &&
      wrapper === previous.wrapper &&
      menu === previous.menu
    );
  }
}
