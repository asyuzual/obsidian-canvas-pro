import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roomAbove} from './overlay';
import type {NodeState} from './viewport';

const node = (x: number, y: number, width: number, height: number) =>
  ({
    el: {} as HTMLElement,
    rect: {x, y, width, height},
    group: false,
    unloaded: true,
    editing: false,
  }) as NodeState;

void test('measures the gap up to the nearest node above', () => {
  // The GSE map: "A · 答案" ends 130 units above the first group.
  const answer = node(400, -640, 2300, 230);
  const group = node(-20, -280, 740, 1270);
  const inside = node(0, -240, 700, 250);
  const beside = node(780, -280, 740, 1270);
  assert.equal(roomAbove(group, [answer, group, inside, beside]), 130);
});

void test('ignores nodes that are not straight above', () => {
  const group = node(0, 0, 100, 100);
  const offToTheSide = node(500, -300, 100, 100);
  assert.equal(roomAbove(group, [group, offToTheSide]), Infinity);
});
