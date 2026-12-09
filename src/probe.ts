import {label} from './language';
/**
 * Probe report: a summary of the current canvas viewport.
 *
 * The facts are gathered by `collectProbe` in main.ts; this file only turns
 * them into text, so it stays pure and testable.
 */

export interface ProbeFacts {
  apiVersion: string;
  proportional?: boolean;
  available?: string[];
  unavailable?: string[];
  failed?: string[];
  /** canvas.scale, if the internal field exists */
  scale?: number;
  /** inline transform of the .canvas layer */
  layerTransform?: string;
  /** text and file cards currently in the DOM */
  cardsInDom: number;
  /** of those, how many show the placeholder instead of content */
  cardsUnloaded: number;
  groupsInDom: number;
}

export function formatProbe(f: ProbeFacts): string {
  const pct =
    f.scale === undefined
      ? label('未知', 'unknown')
      : `${(f.scale * 100).toFixed(1)}%`;
  let mode: string;
  if (f.cardsInDom === 0) mode = label('视口里没有卡片', 'No cards in view');
  else if (f.cardsUnloaded === 0)
    mode = label('原生显示：卡片内容都在', 'All cards are rendered');
  else if (f.cardsUnloaded === f.cardsInDom)
    mode = label('占位块：卡片内容都被卸载了', 'All cards are placeholders');
  else mode = label('过渡中：部分卡片被卸载', 'Some cards are placeholders');

  const lines = [
    label('Canvas in Flow 探测报告', 'Canvas in Flow diagnostic report'),
    '',
    label(
      `- Obsidian API 版本：${f.apiVersion}`,
      `- Obsidian API version: ${f.apiVersion}`,
    ),
    label(`- 当前缩放：${pct}`, `- Zoom: ${pct}`),
    label(
      `- 视口里的卡片：${f.cardsInDom} 张（另有 ${f.groupsInDom} 个分组）`,
      `- Cards in view: ${f.cardsInDom} (${f.groupsInDom} groups)`,
    ),
    label(
      `- 其中显示为占位块：${f.cardsUnloaded} 张`,
      `- Placeholders: ${f.cardsUnloaded}`,
    ),
    label(`- 判断：${mode}`, `- Status: ${mode}`),
    label(
      `- 画布层 transform：${f.layerTransform ?? label('没找到 .canvas 元素', 'Canvas element not found')}`,
      `- Canvas transform: ${f.layerTransform ?? label('没找到 .canvas 元素', 'Canvas element not found')}`,
    ),
  ];
  if (f.proportional)
    lines.push(
      label(
        '- 显示方式：整张卡片按比例缩放',
        '- Display: proportional card scaling',
      ),
    );
  if (f.available?.length)
    lines.push(
      label(
        `- 可用：${f.available.join('、')}`,
        `- Available: ${f.available.join(', ')}`,
      ),
    );
  if (f.unavailable?.length)
    lines.push(
      label(
        `- 接口缺失：${f.unavailable.join('、')}`,
        `- Unsupported: ${f.unavailable.join(', ')}`,
      ),
    );
  if (f.failed?.length)
    lines.push(
      label(
        `- 启动或检查失败：${f.failed.join('、')}`,
        `- Failed: ${f.failed.join(', ')}`,
      ),
    );
  return lines.join('\n');
}
