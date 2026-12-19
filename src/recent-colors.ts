import type {App} from 'obsidian';

const key = 'canvas-lod:recent-colors';
const limit = 6;

// Keep native preset IDs intact so a theme change updates their appearance.
export function isPreset(value: string) {
  return /^[1-6]$/.test(value);
}

function parseColor(value: unknown) {
  if (
    typeof value === 'string' &&
    (isPreset(value) || /^#[0-9a-f]{6}$/i.test(value))
  )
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
        const color = parseColor(item);
        if (color) colors.add(color);
        if (colors.size === limit) break;
      }
    }
    return [...colors];
  }

  remember(value: string) {
    const color = parseColor(value);
    if (!color) return;
    const previous = this.list();
    if (previous[0] === color) return;
    const next = [color, ...previous.filter(c => c !== color)];
    this.app.saveLocalStorage(key, next.slice(0, limit));
  }
}
