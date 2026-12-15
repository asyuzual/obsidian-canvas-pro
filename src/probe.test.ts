import {test} from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {check} from './property';
import {setReleaseLanguage} from './language';
import {formatProbe} from './probe';

void test('both languages distinguish empty, visible, partial and placeholder modes and feature status', () =>
  check(
    fc.property(
      fc.nat(5000),
      fc.nat(5000),
      fc.boolean(),
      fc.constantFrom('zh-CN', 'zh_TW', 'en', 'de'),
      (n, m, on, lang) => {
        setReleaseLanguage(lang);
        const zh = lang.startsWith('zh');
        const modes = zh
          ? ['视口里没有卡片', '原生显示', '过渡中', '占位块']
          : [
              'No cards',
              'All cards are rendered',
              'Some cards',
              'All cards are placeholders',
            ];
        for (const [total, hidden, index] of [
          [0, 0, 0],
          [n + 1, 0, 1],
          [n + m + 2, m + 1, 2],
          [n + 1, n + 1, 3],
        ]) {
          const report = formatProbe({
            apiVersion: '1.15.1',
            cardsInDom: total,
            cardsUnloaded: hidden,
            groupsInDom: m,
            proportional: on,
            scale: on ? 0.322 : undefined,
            available: ['A', 'B'],
            unavailable: ['C'],
            failed: ['D'],
          });
          assert.ok(report.startsWith('Canvas Pro '));
          assert.ok(report.includes(modes[index]));
          assert.ok(report.includes(on ? '32.2%' : zh ? '未知' : 'unknown'));
          assert.equal(
            report.includes(
              zh ? '整张卡片按比例缩放' : 'proportional card scaling',
            ),
            on,
          );
          for (const status of zh
            ? ['可用：A、B', '接口缺失：C', '启动或检查失败：D']
            : ['Available: A, B', 'Unsupported: C', 'Failed: D'])
            assert.ok(report.includes(status));
        }
      },
    ),
  ));
