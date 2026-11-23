/**
 * Probe report: a readable summary of what the overlay relies on.
 *
 * The facts are gathered by `collectProbe` in main.ts; this file only turns
 * them into text, so it stays pure and testable.
 */

export interface ProbeFacts {
  apiVersion: string;
  /** canvas.scale, if the internal field exists */
  scale?: number;
  /** inline transform of the .canvas layer */
  layerTransform?: string;
  /** text and file cards currently in the DOM */
  cardsInDom: number;
  /** of those, how many show the placeholder instead of content */
  cardsUnloaded: number;
  groupsInDom: number;
  /** note text size, as the plugin measured it */
  baseFontPx?: number;
  /** zoom from which Obsidian shows the cards itself */
  readScale?: number;
}

export function formatProbe(f: ProbeFacts): string {
  const pct = f.scale === undefined ? '未知' : `${(f.scale * 100).toFixed(1)}%`;
  let mode: string;
  if (f.cardsInDom === 0) mode = '视口里没有卡片';
  else if (f.cardsUnloaded === 0) mode = '原生显示：卡片内容都在';
  else if (f.cardsUnloaded === f.cardsInDom)
    mode = '占位块：卡片内容都被卸载了';
  else mode = '过渡中：部分卡片被卸载';

  const lines = [
    'Canvas LOD 探测报告',
    '',
    `- Obsidian API 版本：${f.apiVersion}`,
    `- 当前缩放：${pct}`,
    `- 视口里的卡片：${f.cardsInDom} 张（另有 ${f.groupsInDom} 个分组）`,
    `- 其中显示为占位块：${f.cardsUnloaded} 张`,
    `- 判断：${mode}`,
    `- 画布层 transform：${f.layerTransform ?? '没找到 .canvas 元素'}`,
  ];
  if (f.baseFontPx !== undefined && f.readScale !== undefined) {
    lines.push(
      `- 正文字号：${f.baseFontPx}px，缩放到 ${(f.readScale * 100).toFixed(0)}% 以上交给 Obsidian 显示全文`,
    );
  }
  return lines.join('\n');
}
