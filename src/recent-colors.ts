import type {App} from 'obsidian';

const key = 'canvas-lod:recent-colors';
const limit = 6;
const menus = new WeakMap<object, Set<() => void>>();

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

  subscribe(refresh: () => void) {
    let listeners = menus.get(this.app);
    if (!listeners) menus.set(this.app, (listeners = new Set()));
    listeners.add(refresh);
    return () => {
      listeners.delete(refresh);
    };
  }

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
    menus.get(this.app)?.forEach(refresh => refresh());
  }
}

/** Native marquee selection can include the lines between selected cards.
 * Require at least one card and reject stale or unknown objects by identity. */
export function ownsColorTargets<T extends {id: string}>(
  board: {nodes: ReadonlyMap<string, T>; edges?: ReadonlyMap<string, T>},
  targets: readonly T[],
) {
  let hasCard = false;
  for (const target of targets) {
    if (board.nodes.get(target.id) === target) hasCard = true;
    else if (board.edges?.get(target.id) !== target) return false;
  }
  return hasCard;
}
