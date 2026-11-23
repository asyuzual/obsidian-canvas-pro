import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatProbe} from './probe';

const base = {apiVersion: '1.15.1', cardsInDom: 11, groupsInDom: 2};

void test('reports native mode when nothing is unloaded', () => {
  const s = formatProbe({...base, scale: 0.322, cardsUnloaded: 0});
  assert.match(s, /当前缩放：32\.2%/);
  assert.match(s, /判断：原生显示/);
});

void test('reports placeholder mode when every card is unloaded', () => {
  const s = formatProbe({...base, cardsUnloaded: 11});
  assert.match(s, /当前缩放：未知/);
  assert.match(s, /判断：占位块/);
});

void test('reports where cards are handed over to Obsidian', () => {
  const s = formatProbe({
    ...base,
    cardsUnloaded: 0,
    baseFontPx: 16,
    readScale: 0.75,
  });
  assert.match(s, /正文字号：16px，缩放到 75% 以上交给 Obsidian/);
});
