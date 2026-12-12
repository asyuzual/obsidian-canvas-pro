import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {installEdgeDisplay} from './edge-display';
import {Features} from './lifecycle';
import {check} from './property';

const modulePlan = fc.record({
  ready: fc.integer({min: 0, max: 5}),
  kind: fc.constantFrom('failed', 'function', 'object'),
  closeFails: fc.boolean(),
});

void test('retry only missing features, then release each success once in reverse acquisition order', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const plans = fc.array(modulePlan, {minLength: 1, maxLength: 15});
  check(
    fc.property(plans, fc.integer({min: 0, max: 6}), (plan, retries) => {
      warn.mock.resetCalls();
      const features = new Features();
      const closed: string[] = [];
      const calls = plan.map(() => 0);
      const host = {
        get broken(): never {
          throw Error('private API');
        },
      };
      plan.forEach(({ready, kind, closeFails}, i) => {
        const close = () => {
          closed.push(String(i));
          if (closeFails) throw Error('window closed');
        };
        features.mount(String(i), () => {
          if (calls[i]++ < ready) return null;
          if (kind === 'failed') return host.broken;
          return kind === 'function' ? close : {destroy: close};
        });
      });
      for (let i = 0; i < retries; i++) features.retryMissing();

      // The independent model sorts by readiness, preserving registration order on ties.
      const ids = Object.keys(plan);
      const at = (id: string) => plan[Number(id)];
      const ready = ids
        .filter(id => at(id).ready <= retries)
        .sort((a, b) => at(a).ready - at(b).ready);
      const active = ready.filter(id => at(id).kind !== 'failed');
      const failed = ready.filter(id => at(id).kind === 'failed');
      assert.deepEqual(features.active, active);
      assert.deepEqual(features.failed, failed);
      assert.deepEqual(
        features.unavailable,
        ids.filter(id => at(id).ready > retries),
      );
      features.destroy();
      features.retryMissing();
      features.destroy();
      assert.deepEqual(
        calls,
        plan.map(p => 1 + Math.min(p.ready, retries)),
      );
      assert.deepEqual(closed, active.reverse());
      assert.equal(
        warn.mock.callCount(),
        failed.length + active.filter(id => at(id).closeFails).length,
      );
    }),
  );
});

void test('edge attachment failure and normal unload both release the observer and its CSS changes', () => {
  const stage = fc.constantFrom('observe', 'paint', 'unload', 'overflow');
  check(
    fc.property(stage, fc.integer({min: 1, max: 10000}), (stop, percent) => {
      const styles = new Map<string, string>();
      const classes = new Set<string>();
      let disconnects = 0;
      class Observer {
        observe() {
          if (stop === 'observe') throw Error('detached');
        }
        disconnect() {
          disconnects++;
        }
      }
      const layer = {
        classList: {
          add: classes.add.bind(classes),
          remove: classes.delete.bind(classes),
        },
        style: {
          transform: `scale(${stop === 'overflow' ? Number.MIN_VALUE : percent / 100})`,
          setProperty(key: string, value: string) {
            styles.set(key, value);
            if (stop === 'paint') throw Error('detached');
          },
          removeProperty: styles.delete.bind(styles),
        },
        ownerDocument: {defaultView: {MutationObserver: Observer}},
      } as unknown as HTMLElement;
      if (stop === 'overflow') {
        const dispose = installEdgeDisplay(layer);
        assert.equal(styles.size, 0);
        dispose();
      } else if (stop === 'unload') {
        const dispose = installEdgeDisplay(layer);
        const multiplier = Number(styles.get('--canvas-lod-edge-multiplier'));
        const expected = Math.max(1.3, 2 * Math.sqrt(percent / 100));
        assert.ok(
          Math.abs(2 * multiplier * (percent / 100) - expected) < 1e-12,
        );
        dispose();
        dispose();
      } else assert.throws(() => installEdgeDisplay(layer), /detached/);
      assert.equal(disconnects, 1);
      assert.equal(classes.size + styles.size, 0);
    }),
  );
});
