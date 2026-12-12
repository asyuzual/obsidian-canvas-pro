import fc from 'fast-check';

/** Fixed seed in CI. Replay a shrunk case with FC_SEED and FC_PATH. */
export function check<T>(
  property: fc.IAsyncProperty<T>,
  numRuns?: number,
): Promise<void>;
export function check<T>(property: fc.IProperty<T>, numRuns?: number): void;
export function check<T>(
  property: fc.IProperty<T> | fc.IAsyncProperty<T>,
  numRuns = 128,
) {
  return fc.assert(property, {
    numRuns: Number(process.env.FC_RUNS ?? numRuns),
    seed: Number(process.env.FC_SEED ?? 12122026),
    path: process.env.FC_PATH ?? '',
  });
}
