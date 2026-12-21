import {appendCards} from './child-transfer';
import {assignIdentity, identity} from './card-link-data';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import type {CanvasData, CanvasFileData} from 'obsidian/canvas';
import {extractionCounts, extractPlan} from './nested-extract';
import {check} from './property';

const box = {x: 0, y: 0, width: 180, height: 100};
const entry: CanvasFileData = {
  ...box,
  type: 'file',
  id: 'entry',
  file: '文法.canvas',
  canvasLodChild: true,
};
const path = '日本語.canvas';

function fixture(): CanvasData {
  return {
    nodes: [
      {...box, id: 'g', type: 'group', label: '教科書'},
      {
        ...box,
        x: -400,
        y: -80,
        id: 't',
        type: 'text',
        text: '==日本語==を勉強しています。',
        canvasLodSticky: true,
        canvasLodBorderless: true,
        canvasLodPreview: true,
        canvasLodInk: {version: 1, strokes: [{id: 'local'}]},
        canvasLodMarginNotes: [{id: 'note', quote: '日本語', text: 'langue'}],
      },
      {...box, id: 'l', type: 'link', url: 'https://example.org'},
      {
        ...box,
        id: 'f',
        type: 'file',
        file: 'français.md',
        subpath: '#Bonjour',
        future: [1, 2],
      },
    ],
    edges: [
      {id: 'in', fromNode: 'g', toNode: 't', toSide: 'top'},
      {id: 'inside', fromNode: 'f', toNode: 't', color: '5'},
      {id: 'out', fromNode: 't', toNode: 'l', label: '関連'},
      {id: 'outside', fromNode: 'g', toNode: 'l'},
    ],
    canvasLodInk: {version: 1, strokes: [{id: 'board'}]},
    extra: {version: 2},
  };
}

void test('a child keeps z-order, pins, ink and card data, leaving board annotations at home', () => {
  const source = fixture();
  const {parent, child, crossing} = extractPlan(
    source,
    new Set(['f', 't']),
    entry,
    path,
  );
  assert.equal(crossing, 2);
  assert.deepEqual(child, {
    nodes: [{...source.nodes[1], canvasLodRecallSource: path}, source.nodes[3]],
    edges: [source.edges[1]],
  });
  assert.deepEqual(parent, {
    ...source,
    nodes: [source.nodes[0], {...entry, x: -200, y: -40}, source.nodes[2]],
    edges: [
      {...source.edges[0], toNode: entry.id, canvasLodToNodes: ['t']},
      {...source.edges[2], fromNode: entry.id, canvasLodFromNodes: ['t']},
      source.edges[3],
    ],
  });
  // A native import mutating a nested object cannot corrupt rollback data.
  (child.nodes[1].future as number[]).push(3);
  parent.nodes[1].x = 1;
  (parent.extra as {version: number}).version = 0;
  assert.deepEqual(source, fixture());
  assert.equal(entry.x, 0);
});

void test('each side keeps its own endpoint path, and moving a text card twice keeps its FSRS origin', () => {
  const first = extractPlan(fixture(), new Set(['t']), entry, path);
  const next = {...entry, id: 'next', file: '動詞.canvas'};
  const second = extractPlan(first.parent, new Set([entry.id]), next, path);
  const other = {...entry, id: 'other', file: '資料.canvas'};
  const third = extractPlan(second.parent, new Set(['g']), other, path);
  assert.deepEqual(third.parent.edges[0], {
    ...fixture().edges[0],
    fromNode: other.id,
    toNode: next.id,
    canvasLodFromNodes: ['g'],
    canvasLodToNodes: [entry.id, 't'],
  });
  const nested = extractPlan(first.child, new Set(['t']), next, entry.file);
  assert.deepEqual(nested.child.nodes, first.child.nodes);
});

void test('partitioning keeps every edge exactly once, including loops and parallel directed links', () => {
  const ids = fixture().nodes.map(n => n.id);
  const endpoint = fc.constantFrom(...ids);
  const route = fc.array(endpoint);
  check(
    fc.property(
      fc.subarray(ids, {minLength: 1}),
      fc.array(
        fc.record({
          fromNode: endpoint,
          toNode: endpoint,
          label: fc.string(),
          canvasLodFromNodes: route,
          canvasLodToNodes: route,
        }),
      ),
      (picked, links) => {
        const source = fixture();
        const selected = new Set(picked);
        const expected = links.map((link, i) => ({
          id: 'e' + i,
          ...link,
          fromEnd: 'arrow' as const,
          toEnd: 'none' as const,
          custom: {i},
        }));
        source.edges = structuredClone(expected);
        const {parent, child, crossing} = extractPlan(
          source,
          selected,
          entry,
          path,
        );
        assert.deepEqual(source.edges, expected);
        const inside = expected.filter(
          e => selected.has(e.fromNode) && selected.has(e.toNode),
        );
        assert.deepEqual(child.edges, inside);
        const outside = expected.filter(
          e => !selected.has(e.fromNode) || !selected.has(e.toNode),
        );
        const rewired = outside.filter(
          e => selected.has(e.fromNode) || selected.has(e.toNode),
        );
        assert.equal(crossing, rewired.length);
        assert.deepEqual(extractionCounts(source, selected), {
          nodes: child.nodes.length,
          internal: child.edges.length,
          crossing,
        });
        assert.deepEqual(
          parent.edges,
          outside.map(e => {
            if (selected.has(e.fromNode))
              return {
                ...e,
                fromNode: entry.id,
                canvasLodFromNodes: [e.fromNode, ...e.canvasLodFromNodes],
              };
            if (selected.has(e.toNode))
              return {
                ...e,
                toNode: entry.id,
                canvasLodToNodes: [e.toNode, ...e.canvasLodToNodes],
              };
            return e;
          }),
        );
      },
    ),
  );
});

void test('empty or stale selections, corrupt graphs and conflicting metadata fail without modifying the input', () => {
  const source = fixture();
  for (const pick of [[], ['missing'], ['t', 'gone']])
    assert.throws(() => extractPlan(source, new Set(pick), entry, path));
  const selected = new Set(['t']);
  for (const patch of [
    {id: 'g'},
    {id: 'in'},
    {file: path},
    {file: 'note.md'},
    {width: 0},
    {canvasLodChild: false},
  ])
    assert.throws(() =>
      extractPlan(source, selected, {...entry, ...patch}, path),
    );
  for (const [field, changes] of [
    ['nodes', {id: 'g'}],
    ['nodes', {height: NaN}],
    ['nodes', {canvasLodRecallSource: {unknown: true}}],
    ['edges', {id: 'in'}],
    ['edges', {fromNode: 'gone'}],
    ['edges', {toNode: 'in'}],
    ['edges', {fromNode: 'g', canvasLodToNodes: [null]}],
  ] as const) {
    const invalid = fixture();
    Object.assign(invalid[field][1], changes);
    const original = structuredClone(invalid);
    assert.throws(() => extractPlan(invalid, selected, entry, path));
    assert.deepEqual(invalid, original);
  }
  assert.deepEqual(source, fixture());
});

void test('dropping on an existing child preserves its position, prior cards, IDs, notes, ink and crossing edges', () =>
  check(
    fc.property(fc.uuid(), fc.integer(), fc.integer(), (id, x, y) => {
      const board = fixture();
      board.nodes.push({...entry, x, y});
      board.nodes[1] = assignIdentity(board.nodes[1], id);
      const snapshot = structuredClone(board);
      const {parent, child} = extractPlan(
        board,
        new Set(['t', 'f']),
        entry,
        path,
        true,
      );
      assert.deepEqual(board, snapshot);
      assert.deepEqual(parent.nodes.at(-1), {...entry, x, y});
      assert.equal(parent.nodes.filter(n => n.id === entry.id).length, 1);
      assert.ok(parent.edges.some(e => e.fromNode === entry.id));
      assert.ok(parent.edges.some(e => e.toNode === entry.id));
      const existing = {
        ...box,
        x,
        y,
        id: 'resident',
        type: 'text',
        text: 'keep me',
      };
      const raw = JSON.stringify({
        nodes: [existing],
        edges: [],
        extension: 42,
      });
      const merged = JSON.parse(appendCards(raw, child)) as CanvasData;
      assert.equal(merged.extension, 42);
      assert.deepEqual(merged.nodes[0], existing);
      assert.equal(identity(merged.nodes[1]), id);
      assert.ok(merged.nodes[1].x > existing.x + existing.width);
      assert.equal(merged.nodes[2].x - merged.nodes[1].x, 400);
      assert.deepEqual(
        merged.nodes[1].canvasLodMarginNotes,
        board.nodes[1].canvasLodMarginNotes,
      );
      assert.deepEqual(
        merged.nodes[1].canvasLodInk,
        board.nodes[1].canvasLodInk,
      );
      assert.deepEqual(merged.edges, child.edges);
      assert.throws(() => appendCards(JSON.stringify(merged), child));
      assert.throws(() =>
        extractPlan(board, new Set(['entry']), entry, path, true),
      );
    }),
  ));

void test('separate drops into the same canvas restore both endpoints exactly once', () =>
  check(
    fc.property(
      fc.boolean(),
      fc.string(),
      fc.array(fc.uuid(), {maxLength: 4}),
      (reverse, label, route) => {
        const original = fixture();
        const edge = {
          id: 'edge',
          fromNode: 't',
          toNode: 'f',
          label,
          color: '1',
          fromSide: 'right' as const,
          toSide: 'left' as const,
          ...(route.length ? {canvasLodFromNodes: route} : {}),
        };
        original.edges = [
          edge,
          {id: 'self', fromNode: entry.id, toNode: entry.id},
        ];
        original.nodes.push(entry);
        let parent = original;
        let raw = '{}';
        for (const id of reverse ? ['f', 't'] : ['t', 'f']) {
          const plan = extractPlan(parent, new Set([id]), entry, path, true);
          raw = appendCards(raw, plan.child);
          parent = plan.parent;
        }
        assert.deepEqual(parent.edges, [original.edges[1]]);
        assert.deepEqual((JSON.parse(raw) as CanvasData).edges, [edge]);
      },
    ),
  ));
