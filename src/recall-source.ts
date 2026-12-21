import type {App, Plugin, TAbstractFile, TFolder} from 'obsidian';
import {attempt} from './lifecycle';

type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;
const prefix = 'canvas-lod:recall-source:';
const cache = new WeakMap<Storage, Map<string, string>>();

// Schedules created before stable IDs were keyed by the original path.
// Keep that input stable without modifying a canvas or rewriting its grades.
export function recallSource(app: Storage, path: string) {
  let paths = cache.get(app);
  if (!paths) cache.set(app, (paths = new Map<string, string>()));
  const found = paths.get(path);
  if (found) return found;
  const raw: unknown = attempt(
    'review origin',
    () => app.loadLocalStorage(prefix + path) as unknown,
  );
  const source = typeof raw === 'string' && /\.canvas$/i.test(raw) ? raw : path;
  paths.set(path, source);
  return source;
}
export function renameSource(app: Storage, old: string, path: string) {
  if (!/\.canvas$/i.test(old) || !/\.canvas$/i.test(path) || old === path)
    return;
  const source = recallSource(app, old);
  const paths = cache.get(app)!;
  paths.set(path, source);
  // Reusing the vacated path must not claim the previous owner's grades.
  const vacant = crypto.randomUUID() + '.canvas';
  paths.set(old, vacant);
  app.saveLocalStorage(prefix + path, source === path ? null : source);
  app.saveLocalStorage(prefix + old, vacant);
}
export function trackReviewSources(plugin: Plugin) {
  const {app} = plugin;
  plugin.registerEvent(
    app.vault.on('rename', (item, old) => {
      function visit(file: TAbstractFile | TFolder) {
        if ('children' in file) {
          for (const child of file.children) visit(child);
        } else if (/\.canvas$/i.test(file.path)) {
          const prior = old + file.path.slice(item.path.length);
          attempt('rename review source', () =>
            renameSource(app, prior, file.path),
          );
        }
      }
      visit(item);
    }),
  );
}
