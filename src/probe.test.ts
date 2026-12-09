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

void test('reports proportional zoom when native content is retained', () => {
  const s = formatProbe({...base, cardsUnloaded: 0, proportional: true});
  assert.match(s, /整张卡片按比例缩放/);
});

void test('reports supported, missing and failed modules separately', () => {
  const s = formatProbe({
    ...base,
    cardsUnloaded: 0,
    available: ['复制', '批注'],
    unavailable: ['创建副本'],
    failed: ['等比缩放'],
  });
  assert.match(s, /可用：复制、批注/);
  assert.match(s, /接口缺失：创建副本/);
  assert.match(s, /启动或检查失败：等比缩放/);
});
