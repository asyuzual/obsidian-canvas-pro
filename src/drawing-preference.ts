import type {App} from 'obsidian';
import {attempt} from './lifecycle';

const key = 'canvas-lod:excalidraw-button';

// A device can have different community plugins from another device syncing
// the same vault. Keep this UI choice local and independent of review data.
export class DrawingPreference {
  private value: boolean;

  constructor(
    private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>,
    private readonly changed: (enabled: boolean) => void,
  ) {
    const saved = attempt('drawing preference', (): unknown =>
      app.loadLocalStorage(key),
    );
    this.value = saved === true;
  }

  get enabled() {
    return this.value;
  }

  set(enabled: boolean) {
    if (enabled === this.value) return;
    this.app.saveLocalStorage(key, enabled);
    this.value = enabled;
    this.changed(enabled);
  }
}
