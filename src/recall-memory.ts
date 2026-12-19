import {createHash} from 'node:crypto';
import type {Plugin} from 'obsidian';
import {createEmptyCard, fsrs, Rating, S_MAX, S_MIN, State} from 'ts-fsrs';
import type {Card} from 'ts-fsrs';
import {sameData} from './json-data';

const FIELD = 'canvasLodRecallV1';
const KEY = /^[0-9a-f]{64}$/;
// Advance a remembered item directly to review. A miss gets a short retry.
const scheduler = fsrs({
  enable_fuzz: false,
  learning_steps: ['10m'],
  relearning_steps: ['10m'],
});
const MAX_INTERVAL_MS = scheduler.parameters.maximum_interval * 86_400_000;
const reviewStates = new Set<number>([
  State.Learning,
  State.Review,
  State.Relearning,
]);

/** A source may appear in several canvases. Keep identities independent of
 * position and formatting. Neither the source nor the prompt goes to disk. */
export function recallKey(
  source: string,
  context: string,
  answer: string,
  occurrence: number,
): string {
  return createHash('sha256')
    .update(JSON.stringify([source, context, answer, occurrence]))
    .digest('hex');
}

type Progress = Omit<Card, 'due' | 'last_review'> & {
  due: number;
  last_review: number;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function valid(value: unknown): value is Progress {
  if (!record(value) || Object.keys(value).length !== 10) return false;
  const {due, last_review, stability, difficulty, reps, lapses, state} = value;
  return (
    natural(last_review) &&
    natural(due) &&
    Number.isFinite(new Date(due).getTime()) &&
    due > last_review &&
    due - last_review <= MAX_INTERVAL_MS &&
    typeof stability === 'number' &&
    stability >= S_MIN &&
    stability <= S_MAX &&
    typeof difficulty === 'number' &&
    difficulty >= 1 &&
    difficulty <= 10 &&
    natural(reps) &&
    reps > 0 &&
    natural(lapses) &&
    lapses <= reps &&
    natural(state) &&
    reviewStates.has(state) &&
    natural(value.scheduled_days) &&
    value.scheduled_days <= scheduler.parameters.maximum_interval &&
    value.learning_steps === 0 &&
    natural(value.elapsed_days)
  );
}

export interface LegacyPrompt {
  first: string;
  second: string;
}

// A pre-table schedule only names the answer. Migrate it on grading, and
// only when both the current card and the stored data identify one prompt.
function previousKey(
  progress: Record<string, Progress>,
  key: string,
  legacy?: LegacyPrompt,
) {
  return legacy &&
    !progress[key] &&
    progress[legacy.first] &&
    !progress[legacy.second]
    ? legacy.first
    : key;
}

export class RecallMemory {
  private progress: Record<string, Progress> = {};
  private pending = Promise.resolve();
  private readonly saving = new Set<string>();

  constructor(
    private readonly plugin: Pick<Plugin, 'loadData' | 'saveData'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Never overwrite unreadable settings. A corrupt individual schedule
   * only makes that prompt available again. */
  private async read() {
    const raw: unknown = await this.plugin.loadData();
    const data = raw === null ? {} : raw;
    if (!record(data)) throw new Error('Invalid plugin data');
    const stored = data[FIELD] === undefined ? {} : data[FIELD];
    if (!record(stored)) throw new Error('Invalid review data');
    const progress: Record<string, Progress> = {};
    for (const [id, item] of Object.entries(stored))
      if (KEY.test(id) && valid(item)) progress[id] = item;
    return {data, progress, stored};
  }

  load(): Promise<boolean> {
    const read = this.pending
      .then(async () => {
        this.progress = (await this.read()).progress;
        return true;
      })
      .catch(() => false);
    this.pending = read.then(() => {});
    return read;
  }

  // null is a previously unseen prompt. An omitted snapshot means manual review.
  snapshot(key: string, legacy?: LegacyPrompt): Readonly<Progress> | null {
    const item = this.progress[previousKey(this.progress, key, legacy)];
    return item ? {...item} : null;
  }

  due(key: string, legacy?: LegacyPrompt): boolean {
    return (
      (this.progress[previousKey(this.progress, key, legacy)]?.due ?? 0) <=
      this.now()
    );
  }

  /** Serialize read/modify/write across all open canvases. Publish an
   * answer only after save succeeds so a failed write can be retried. */
  grade(
    key: string,
    remembered: boolean,
    expected?: Readonly<Progress> | null,
    legacy?: LegacyPrompt,
  ): Promise<boolean | 'stale'> {
    if (
      typeof remembered !== 'boolean' ||
      !KEY.test(key) ||
      this.saving.has(key)
    )
      return Promise.resolve(false);
    this.saving.add(key);
    const result = this.pending
      .then(async () => {
        const {data, progress, stored} = await this.read();
        const now = this.now();
        const previousId = previousKey(progress, key, legacy);
        const current = progress[previousId];
        if (
          expected !== undefined &&
          ((current?.due ?? 0) > now || !sameData(expected, current ?? null))
        ) {
          this.progress = progress;
          return 'stale' as const;
        }
        const previous = current ?? createEmptyCard(now);
        const rating = remembered ? Rating.Good : Rating.Again;
        const {card} = scheduler.next(previous, now, rating);
        const updated = {
          ...card,
          due: card.due.getTime(),
          last_review: now,
        };
        if (!valid(updated)) return false;
        progress[key] = updated;
        const next = {...stored, [key]: updated};
        if (previousId !== key) {
          delete next[previousId];
          delete progress[previousId];
        }
        await this.plugin.saveData({...data, [FIELD]: next});
        this.progress = progress;
        return true;
      })
      .catch(() => false)
      .finally(() => this.saving.delete(key));
    this.pending = result.then(() => {});
    return result;
  }

  flush(): Promise<void> {
    return this.pending;
  }
}
