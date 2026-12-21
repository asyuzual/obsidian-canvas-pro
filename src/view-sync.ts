/** Workspace events invalidate the view snapshot. Commands need a current
 * snapshot immediately. Ordinary notifications can share the next microtask. */
export class ViewSync {
  private dirty = false;
  private queued = false;
  private running = false;
  private stopped = false;

  constructor(private readonly reconcile: () => void) {}

  readonly request = () => {
    if (this.stopped) return;
    this.dirty = true;
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.flush();
    });
  };

  flush() {
    if (!this.dirty || this.running || this.stopped) return;
    // Clear first so an event raised by reconciliation schedules another pass.
    this.dirty = false;
    this.running = true;
    try {
      this.reconcile();
    } finally {
      this.running = false;
    }
  }

  destroy() {
    this.stopped = true;
    this.dirty = false;
  }
}
