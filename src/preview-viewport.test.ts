import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {PreviewViewport} from './preview-viewport';

void test('only a mounted current entrance can activate a preview during rapid pans', () =>
  check(
    fc.property(
      fc.array(
        fc.constantFrom(
          'mount',
          'hide',
          'show',
          'detach',
          'replace',
          'remove',
          'stale',
        ),
        {minLength: 1, maxLength: 80},
      ),
      events => {
        let notify: (el: HTMLElement, show: boolean) => void;
        const watching = new Set<HTMLElement>();
        class Observer {
          constructor(callback: (entries: unknown[]) => void) {
            notify = (target, isIntersecting) =>
              callback([{target, isIntersecting}]);
          }
          observe(el: HTMLElement) {
            watching.add(el);
          }
          unobserve(el: HTMLElement) {
            watching.delete(el);
          }
          disconnect() {
            watching.clear();
          }
        }
        const layer = {
          ownerDocument: {defaultView: {IntersectionObserver: Observer}},
        } as unknown as HTMLElement;
        const card = () => ({parentElement: layer}) as unknown as HTMLElement;
        let old = card();
        let el = card();
        let visible = false;
        let tracked = false;
        const viewport = new PreviewViewport(layer, layer, (_, show) => {
          if (show) assert.ok(watching.has(el) && el.parentElement === layer);
        });
        for (const event of events) {
          if (event === 'mount' || event === 'replace') {
            if (event === 'replace') {
              old = el;
              el = card();
              visible = false;
            }
            Object.assign(el, {parentElement: layer});
            viewport.track('card', el);
            tracked = true;
          } else if (event === 'remove') {
            viewport.track('card', undefined);
            tracked = visible = false;
          } else if (event === 'stale') notify!(old, true);
          else {
            if (event === 'detach') Object.assign(el, {parentElement: null});
            visible = event === 'show' && el.parentElement === layer && tracked;
            notify!(el, event === 'show');
          }
          assert.equal(viewport.has('card'), visible);
          assert.equal(watching.size, Number(tracked));
        }
        viewport.destroy();
        notify!(el, true);
        assert.equal(viewport.has('card'), false);
        assert.equal(watching.size, 0);
      },
    ),
  ));
