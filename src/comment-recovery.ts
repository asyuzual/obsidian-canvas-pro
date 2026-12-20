import type {App} from 'obsidian';

const key = 'canvas-lod:failed-comments';
export interface Draft {
  id: string;
  path: string;
  card: string;
  quote: string;
  text: string;
  time: number;
}

type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;

function isDraft(value: unknown): value is Draft {
  const d = value as Partial<Draft> | null;
  return (
    typeof d?.id === 'string' &&
    typeof d.path === 'string' &&
    typeof d.card === 'string' &&
    typeof d.quote === 'string' &&
    typeof d.text === 'string' &&
    typeof d.time === 'number'
  );
}

export function drafts(app: Storage): Draft[] {
  const data: unknown = app.loadLocalStorage(key);
  if (data === null || data === undefined) return [];
  if (!Array.isArray(data) || !(data as unknown[]).every(isDraft))
    throw Error('Unknown recovery format');
  return data as Draft[];
}

export function removeDraft(app: Storage, id: string) {
  const keep = drafts(app).filter(row => row.id !== id);
  app.saveLocalStorage(key, keep.length ? keep : null);
}

// A recovery record belongs to one editor lifetime, not to the comment.
// Two panes can have different unsaved drafts of the same passage.
export function recovery(
  app: Storage,
  source: Pick<Draft, 'card' | 'path' | 'quote'>,
) {
  let id: string | undefined;
  return {
    save(text: string) {
      id ??= crypto.randomUUID();
      const rows = drafts(app).filter(row => row.id !== id);
      app.saveLocalStorage(key, [
        {id, ...source, text, time: Date.now()},
        ...rows,
      ]);
      return drafts(app).some(row => row.id === id && row.text === text);
    },
    clear() {
      if (!id) return;
      removeDraft(app, id);
      id = undefined;
    },
  };
}
