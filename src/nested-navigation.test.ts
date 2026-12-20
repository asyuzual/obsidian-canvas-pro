import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import type {OpenViewState, TFile, View} from 'obsidian';
import {NestedHistory, restoreVisit} from './nested-history';

const canvas = (path: string) => ({path: path + '.canvas'}) as TFile;
const start = {x: -900.5, y: 0, zoom: -1.75};
const second = {x: 99, y: 112, zoom: 0};

function tab(file: TFile, files: TFile[]) {
  const route = new NestedHistory();
  const calls: Array<{target: TFile; options?: OpenViewState}> = [];
  const leaf = {
    view: undefined as unknown as View,
    async openFile(target: TFile, options?: OpenViewState) {
      calls.push({target, options});
      switchTo(target);
      // Some hosts emit file-open before openFile resolves.
      route.sync(target);
    },
  };
  function switchTo(target: TFile) {
    const view = {
      leaf,
      file: target,
      app: {
        vault: {
          getAbstractFileByPath: (path: string) =>
            files.find(f => f.path === path),
        },
      },
      getViewType: () => 'canvas',
      getState: () => ({viewState: {...start}}),
    };
    leaf.view = view as unknown as View;
    return view;
  }
  switchTo(file);
  route.sync(file);
  return {route, calls, leaf, switchTo};
}

void test('two leaves sharing a child return to the actual parent after rename', async () => {
  const a = canvas('日本語');
  const b = canvas('Français');
  const c = canvas('会話');
  const files = [a, b, c];
  const first = tab(a, files);
  const other = tab(b, files);
  for (const {route, leaf} of [first, other])
    await route.navigate(leaf.view, c);
  a.path = 'Lessons/Japonais.canvas';
  for (const [i, {route, calls, leaf}] of [first, other].entries()) {
    const parent = route.parents[0];
    assert.equal(parent.file, files[i]);
    assert.deepEqual(parent.viewport, start);
    await route.navigate(leaf.view, parent.file, parent);
    assert.equal(calls[1].target.path, files[i].path);
    assert.deepEqual(calls[1].options?.state, {viewState: start});
    assert.equal(route.parents.length, 0);
  }
});

void test('a cycle preserves each visit and breadcrumb jumps to the chosen occurrence', async () => {
  const a = canvas('A');
  const b = canvas('B');
  const {route, calls, leaf} = tab(a, [a, b]);
  await route.navigate(leaf.view, a);
  assert.equal(calls.length, 0);
  await route.navigate(leaf.view, b);
  await route.navigate(leaf.view, a);
  leaf.view.getState = () => ({viewState: second});
  await route.navigate(leaf.view, b);
  assert.deepEqual(
    route.parents.map(v => v.file),
    [a, b, a],
  );
  assert.deepEqual(route.parents[2].viewport, second);
  const earliest = route.parents[0];
  const visit = await route.navigate(leaf.view, a, earliest);
  assert.equal(visit, earliest);
  assert.deepEqual(visit?.viewport, start);
  assert.equal(route.parents.length, 0);
});

void test('native Back restores the nearest visit, external files clear the route', async () => {
  const files = ['A', 'B', 'C', 'D'].map(canvas);
  const [a, b, c, d] = files;
  const {route, leaf} = tab(a, files);
  await route.navigate(leaf.view, b);
  await route.navigate(leaf.view, c);
  assert.equal(route.sync(c), undefined);
  assert.deepEqual(route.sync(b), {file: b, viewport: start});
  assert.deepEqual(
    route.parents.map(v => v.file),
    [a],
  );
  assert.equal(route.sync(d), undefined);
  assert.equal(route.parents.length, 0);
});

void test('native Forward replays only visits undone in the same tab', async () => {
  const files = ['A', 'B', 'C', 'D'].map(canvas);
  const [a, b, c, d] = files;
  const {route, leaf, switchTo} = tab(a, files);
  const native = (file: TFile) => {
    switchTo(file);
    return route.sync(file);
  };
  await route.navigate(leaf.view, b);
  leaf.view.getState = () => ({viewState: second});
  await route.navigate(leaf.view, c);
  const visits = [...route.parents];
  assert.equal(native(b), visits[1]);
  assert.equal(native(a), visits[0]);
  native(b);
  c.path = 'Moved.canvas';
  native(c);
  assert.deepEqual(route.parents, visits);
  assert.deepEqual(native(b)?.viewport, second);
  await route.navigate(leaf.view, d);
  native(b);
  native(c);
  assert.deepEqual(route.parents, []);
});

void test('native Forward cannot restore a different file created at the same path', async () => {
  const a = canvas('A');
  const b = canvas('B');
  const {route, leaf} = tab(a, [a, b]);
  await route.navigate(leaf.view, b);
  route.sync(a);
  route.sync(canvas('B'));
  assert.deepEqual(route.parents, []);
});

void test('a deleted parent and failed opens preserve the previous route', async () => {
  const files = ['A', 'B', 'C'].map(canvas);
  const [a, b, c] = files;
  const {route, leaf} = tab(a, files);
  await route.navigate(leaf.view, b);
  files[0] = canvas('A');
  await assert.rejects(route.navigate(leaf.view, a, route.parents[0]));
  leaf.openFile = async () => {
    throw new Error('Host rejected open');
  };
  await assert.rejects(route.navigate(leaf.view, c));
  assert.equal(route.opening, false);
  assert.deepEqual(
    route.parents.map(v => v.file),
    [a],
  );
});

void test('a pending open follows renames and rejects stale files and duplicate clicks', () =>
  check(
    fc.asyncProperty(
      fc.constantFrom('rename', 'replace', 'delete', 'switch'),
      fc.integer({min: 1, max: 10}),
      fc.string(),
      async (change, count, name) => {
        const files = ['A', 'B', 'C'].map(canvas);
        const [a, b, c] = files;
        const {route, calls, leaf, switchTo} = tab(a, files);
        const pending = route.navigate(leaf.view, b);
        assert.equal(route.opening, true);
        const clicks = Array.from({length: count}, () =>
          route.navigate(leaf.view, c),
        );
        if (change === 'rename') b.path = 'Moved/' + name + '.canvas';
        if (change === 'replace') files[1] = canvas('B');
        if (change === 'delete') files.splice(1, 1);
        if (change === 'switch') switchTo(c);
        await Promise.all([pending, ...clicks]);
        assert.equal(calls.length, 1);
        assert.equal(route.opening, false);
        assert.deepEqual(
          route.parents.map(visit => visit.file),
          change === 'rename' ? [a] : [],
        );
      },
    ),
  ));

void test('viewport fallback preserves zero zoom and skips stale or unsupported views', async () => {
  const a = canvas('A');
  const b = canvas('B');
  const {route, leaf, switchTo} = tab(a, [a, b]);
  const view = leaf.view;
  view.getState = () => ({viewState: {...start, x: NaN}});
  Object.assign(view, {canvas: second});
  await route.navigate(view, b);
  const visit = route.parents[0];
  assert.deepEqual(visit.viewport, second);
  assert.equal(restoreVisit(view, visit), undefined);
  assert.equal(restoreVisit(leaf.view, visit), undefined);
  switchTo(a);
  assert.equal(restoreVisit(leaf.view, visit), false);
  let applied: number[] = [];
  Object.assign(leaf.view, {
    canvas: {setViewport: (...args: number[]) => (applied = args)},
  });
  assert.equal(restoreVisit(leaf.view, visit), true);
  assert.deepEqual(applied, [second.x, second.y, second.zoom]);
});

void test('independent return routes survive parent renames and arbitrary tab order', () =>
  check(
    fc.asyncProperty(
      fc.array(fc.nat(100), {minLength: 1, maxLength: 8}),
      async order => {
        const parents = order.map((_, i) => canvas('parent' + i));
        const child = canvas('shared');
        const tabs = parents.map(parent => tab(parent, [child, ...parents]));
        for (const {route, leaf} of tabs)
          await route.navigate(leaf.view, child);
        for (const [i, parent] of parents.entries())
          parent.path = '新目录/' + i + '.canvas';
        const indices = parents
          .map((_, i) => i)
          .sort((i, j) => order[i] - order[j]);
        for (const i of indices) {
          const {route, leaf, calls} = tabs[i];
          const visit = route.parents[0];
          assert.equal(visit.file, parents[i]);
          await route.navigate(leaf.view, visit.file, visit);
          assert.equal(calls[1].target, parents[i]);
          assert.equal(route.parents.length, 0);
        }
      },
    ),
  ));
