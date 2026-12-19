import type {App} from 'obsidian';

const key = 'canvas-lod:recent-colors';
const limit = 6;

function hex(value: unknown) {
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))
    return value.toLowerCase();
  return undefined;
}

/** Share a small palette across canvases on this device. Read again on
 * commit because another window may have picked a color in the meantime. */
export class RecentColors {
  constructor(
    private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>,
  ) {}

  list(): string[] {
    const data: unknown = this.app.loadLocalStorage(key);
    const colors = new Set<string>();
    if (Array.isArray(data)) {
      for (const item of data as unknown[]) {
        const color = hex(item);
        if (color) colors.add(color);
        if (colors.size === limit) break;
      }
    }
    return [...colors];
  }

  remember(value: string) {
    const color = hex(value);
    if (!color) return;
    const previous = this.list();
    if (previous[0] === color) return;
    const next = [color, ...previous.filter(c => c !== color)];
    this.app.saveLocalStorage(key, next.slice(0, limit));
  }
}
