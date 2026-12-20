import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {RecallMemory, recallKey} from './recall-memory';

const field = 'canvasLodRecallV1';

function storage(initial: unknown = null) {
  return {
    disk: initial,
    writes: 0,
    readable: true,
    writable: true,
    async loadData() {
      if (!this.readable) throw new Error('read');
      return structuredClone(this.disk);
    },
    async saveData(value: unknown) {
      this.writes++;
      if (!this.writable) throw new Error('write');
      this.disk = JSON.parse(JSON.stringify(value));
    },
    records() {
      const data = this.disk as Record<string, Record<string, unknown>>;
      return data[field];
    },
  };
}

void test('question IDs distinguish occurrences, contexts and field boundaries', () =>
  check(
    fc.property(
      fc.string(),
      fc.string(),
      fc.string(),
      fc.nat(),
      (s, q, a, i) => {
        const key = recallKey(s, q, a, i);
        assert.match(key, /^[a-f0-9]{64}$/);
        assert.equal(recallKey(s, q, a, i), key);
        assert.notEqual(recallKey(s, q, a, i + 1), key);
        assert.notEqual(recallKey(s, q + ' ', a, i), key);
        assert.notEqual(recallKey(s, q, a + '!', i), key);
        assert.notEqual(
          recallKey(s + '|', q, a, i),
          recallKey(s, '|' + q, a, i),
        );
      },
    ),
  ));

void test('concurrent answers persist independently without note content or settings loss', async () =>
  check(
    fc.asyncProperty(
      fc.array(fc.boolean(), {minLength: 1, maxLength: 5}),
      fc.jsonValue().map(value => JSON.parse(JSON.stringify(value)) as unknown),
      async (ratings, setting) => {
        const host = storage({theme: 'old'});
        const memory = new RecallMemory(host);
        await memory.load();
        host.disk = {theme: setting};
        const keys = ratings.map((_, i) =>
          recallKey('private-file.md', 'private-context', 'private-answer', i),
        );
        assert.ok(keys.every(key => memory.due(key)));
        assert.equal(host.writes, 0);
        const pending = keys.map((key, i) => memory.grade(key, ratings[i]));
        await memory.flush();
        assert.ok((await Promise.all(pending)).every(Boolean));
        assert.deepEqual(Object.keys(host.records()).sort(), [...keys].sort());
        assert.deepEqual(host.disk, {theme: setting, [field]: host.records()});
        assert.doesNotMatch(JSON.stringify(host.records()), /private-/);
        const reopened = new RecallMemory(host);
        await reopened.load();
        assert.ok(keys.every(key => !reopened.due(key)));
        assert.equal(host.writes, keys.length);
      },
    ),
  ));

void test('failed storage and unsafe data cannot erase other settings or hide an ungraded prompt', async () => {
  const key = recallKey('a', 'b', 'c', 0);
  const host = storage();
  const memory = new RecallMemory(host);
  host.readable = false;
  await memory.load();
  assert.equal(await memory.grade(key, true), false);
  host.readable = true;
  for (const bad of [[], 4, 'unparsed', {[field]: []}, {[field]: 'invalid'}]) {
    host.disk = bad;
    assert.equal(await memory.grade(key, false), false);
    assert.deepEqual(host.disk, bad);
  }
  host.disk = null;
  assert.equal(await memory.grade('raw answer', true), false);
  assert.equal(host.writes, 0);
  host.writable = false;
  assert.equal(await memory.grade(key, true), false);
  assert.ok(memory.due(key));
  host.writable = true;
  assert.equal(await memory.grade(key, false), true);
  assert.ok(!memory.due(key));
});

void test('one in-flight answer cannot be double-counted', () =>
  check(
    fc.asyncProperty(
      fc.string(),
      fc.array(fc.boolean(), {minLength: 2, maxLength: 24}),
      async (question, answers) => {
        const host = storage();
        const key = recallKey('file', question, 'answer', 0);
        const memory = new RecallMemory(host);
        const results = await Promise.all(
          answers.map(answer => memory.grade(key, answer)),
        );
        assert.deepEqual(
          results,
          answers.map((_, i) => i === 0),
        );
        assert.equal(host.writes, 1);
      },
    ),
  ));

void test('a prompt becomes due at the exact FSRS boundary across restarts', async () =>
  check(
    fc.asyncProperty(
      fc.array(fc.boolean(), {minLength: 1, maxLength: 12}),
      async answers => {
        const host = storage();
        const key = recallKey('note', 'question', 'answer', 1);
        let now = Date.UTC(2026, 0, 1);
        for (const [n, remembered] of answers.entries()) {
          const memory = new RecallMemory(host, () => now);
          await memory.load();
          assert.ok(memory.due(key));
          assert.ok(await memory.grade(key, remembered));
          const step = host.records()[key] as {due: number; reps: number};
          assert.ok(step.due > now);
          assert.equal(step.reps, n + 1);
          if (!n && remembered) assert.ok(step.due - now >= 86400000);
          if (!remembered) assert.equal(step.due - now, 600000);
          now = step.due - 1;
          assert.equal(memory.due(key), false);
          now++;
        }
      },
    ),
  ));

void test('a malformed record cannot hide a prompt or poison the next review', async () => {
  const host = storage();
  const key = recallKey('source', 'clue', 'term', 0);
  const peer = recallKey('source', 'clue', 'term', 1);
  const memory = new RecallMemory(host);
  assert.ok(await memory.grade(key, true));
  const valid = host.records()[key] as Record<string, number>;
  for (const entry of [
    {stability: NaN},
    {due: Infinity},
    {difficulty: 11},
    {state: 9},
    {last_review: -1},
    {reps: -1},
    {text: 'answer'},
    {lapses: 9},
  ]) {
    host.disk = {[field]: {[key]: valid, [peer]: {...valid, ...entry}}};
    await memory.load();
    assert.ok(!memory.due(key));
    assert.ok(memory.due(peer));
    assert.ok(await memory.grade(peer, false));
    assert.doesNotMatch(JSON.stringify(host.records()), /answer/);
    assert.deepEqual(host.records()[key], valid);
  }
});

void test('a date outside the JS Date range cannot hide a prompt indefinitely', async () =>
  check(
    fc.asyncProperty(
      fc.integer({min: 1, max: 1000000}),
      fc.boolean(),
      async (offset, rating) => {
        const host = storage();
        const key = recallKey('source', 'context', 'answer', 0);
        const memory = new RecallMemory(host);
        assert.ok(await memory.grade(key, rating));
        const due = 8640000000000000 + offset;
        Object.assign(host.records()[key] as object, {
          due,
          last_review: due - 1,
        });
        assert.ok(await memory.load());
        assert.ok(memory.due(key));
        assert.equal(memory.snapshot(key), null);
      },
    ),
  ));

void test('smart review reloads progress and skips a prompt graded by another instance', async () => {
  const key = recallKey('a', 'b', 'c', 0);
  const host = storage();
  const now = Date.UTC(2026, 0, 1);
  const local = new RecallMemory(host, () => now);
  const peer = new RecallMemory(host, () => now);
  assert.equal(await local.load(), true);
  const question = local.snapshot(key);
  assert.equal(question, null);
  assert.equal(await peer.grade(key, true), true);
  const saved = structuredClone(host.disk);
  assert.equal(await local.grade(key, false, question), 'stale');
  assert.equal(local.due(key), false);
  assert.deepEqual(host.disk, saved);
  assert.equal(host.writes, 1);
  assert.equal(await local.grade(key, false, local.snapshot(key)), 'stale');
  assert.equal(host.writes, 1);
  // An explicitly requested manual round can still reschedule early.
  assert.equal(await local.grade(key, false), true);
  assert.equal(host.writes, 2);
});

void test('even an already due replacement needs a fresh question before smart grading', async () => {
  const key = recallKey('a', 'b', 'c', 0);
  const host = storage();
  let now = Date.UTC(2026, 0, 1);
  const local = new RecallMemory(host, () => now);
  const peer = new RecallMemory(host, () => now);
  await local.grade(key, false);
  now += 600000;
  const old = local.snapshot(key);
  assert.equal(local.due(key), true);
  await peer.grade(key, false);
  assert.equal(await local.load(), true);
  assert.equal(local.due(key), false);
  now += 600000;
  assert.equal(local.due(key), true);
  assert.equal(await local.grade(key, true, old), 'stale');
  assert.equal(host.writes, 2);
  assert.equal(await local.grade(key, true, local.snapshot(key)), true);
  assert.equal(host.writes, 3);
});

void test('refresh queues behind pending grades and reports unreadable progress', async () => {
  const key = recallKey('a', 'b', 'c', 0);
  const host = storage();
  const memory = new RecallMemory(host);
  const grade = memory.grade(key, true, null);
  assert.equal(await memory.load(), true);
  assert.ok(await grade);
  assert.equal(memory.due(key), false);
  host.readable = false;
  assert.equal(await memory.load(), false);
  assert.equal(host.writes, 1);
  host.readable = true;
  assert.equal(await memory.load(), true);
});

void test('only a unique legacy answer can migrate and it moves on a successful grade', async () => {
  const first = recallKey('source', 'no', 'no', 0);
  const second = recallKey('source', 'no', 'no', 1);
  const key = recallKey('source', 'Question B', 'no', 0);
  const legacy = {first, second};
  for (const duplicate of [true, false]) {
    const host = storage();
    const memory = new RecallMemory(host);
    assert.ok(await memory.grade(first, true));
    if (duplicate) assert.ok(await memory.grade(second, true));
    const original = memory.snapshot(first);
    assert.deepEqual(memory.snapshot(key, legacy), duplicate ? null : original);
    assert.equal(memory.due(key, legacy), duplicate);
    const before = structuredClone(host.disk);
    host.writable = false;
    assert.equal(await memory.grade(key, true, undefined, legacy), false);
    assert.deepEqual(host.disk, before);
    host.writable = true;
    assert.ok(await memory.grade(key, true, undefined, legacy));
    assert.equal(memory.snapshot(key)?.reps, duplicate ? 1 : 2);
    assert.equal(first in host.records(), duplicate);
  }
});

void test('grading does not discard unrelated progress from a newer format', async () => {
  const other = recallKey('other', 'prompt', 'answer', 0);
  const newer = {version: 99, score: [1, 2]};
  const host = storage({[field]: {[other]: newer}});
  const memory = new RecallMemory(host);
  assert.ok(await memory.grade(recallKey('source', 'q', 'a', 0), true));
  assert.deepEqual(host.records()[other], newer);
});
