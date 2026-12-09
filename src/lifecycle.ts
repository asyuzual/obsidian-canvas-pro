/** Isolate a synchronous host call, including access to private getters. */
export function attempt<T>(feature: string, action: () => T): T | undefined {
  try {
    return action();
  } catch (error) {
    console.warn(`[canvas-lod] ${feature}`, error);
    return undefined;
  }
}

/** Record resources as they are acquired. Rollback and unload use the
 * same reverse order, even when one of the host's disposers throws. */
export class Cleanup {
  private readonly actions: Array<() => void> = [];

  add(action: () => void) {
    this.actions.push(action);
  }

  dispose() {
    while (this.actions.length) attempt('cleanup', this.actions.pop()!);
  }
}

type Resource = (() => void) | {destroy(): void};

export class Features {
  private readonly cleanup = new Cleanup();
  readonly active: string[] = [];
  private readonly pending = new Map<string, () => Resource | null>();

  get unavailable() {
    return [...this.pending.keys()];
  }
  readonly failed: string[] = [];

  mount(name: string, install: () => Resource | null) {
    const resource = attempt(name, install);
    if (resource === null) {
      // Layout events can arrive before the host has finished attaching.
      this.pending.set(name, install);
      return;
    }
    this.pending.delete(name);
    if (!resource) {
      this.failed.push(name);
      return;
    }
    this.active.push(name);
    this.cleanup.add(() => {
      if (typeof resource === 'function') resource();
      else resource.destroy();
    });
  }

  retryMissing() {
    for (const [name, install] of this.pending) this.mount(name, install);
  }

  destroy() {
    this.pending.clear();
    this.cleanup.dispose();
  }
}
