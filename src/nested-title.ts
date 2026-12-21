// Parent previews are text only. Never render embeds or execute code blocks.
function titleText(raw: string) {
  return raw
    .replace(
      /!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
      (_match: string, target: string, alias?: string) => alias ?? target,
    )
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|==|~~|\x60+)(.+?)\1/g, '$2')
    .replace(/(^|\s)(\*|_)(\S.*?\S|\S)\2(?=\s|$)/g, '$1$3')
    .trim();
}

/** Prefer the first heading at the highest level, even below an introduction. */
export function previewTitle(markdown: string): string {
  let title = '';
  let level = 7;
  let fence = '';
  let previous = '';
  let blockEnd = '';
  for (const match of markdown.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const line = match[1];
    if (blockEnd) {
      if (
        blockEnd === '-->'
          ? line.trimEnd().endsWith(blockEnd)
          : line.trim() === blockEnd
      )
        blockEnd = '';
      continue;
    }
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter?.[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
      continue;
    }
    if (delimiter) {
      previous = '';
      fence = delimiter[1];
      continue;
    }
    const trimmed = line.trim();
    if (
      match.index === 0 &&
      trimmed === '---' &&
      /[\r\n]---[ \t]*(?:[\r\n]|$)/.test(markdown)
    ) {
      blockEnd = '---';
      continue;
    }
    if (trimmed === '%%' || trimmed === '$$' || trimmed === '<!--') {
      blockEnd = trimmed === '<!--' ? '-->' : trimmed;
      previous = '';
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line);
    const underline = previous && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line);
    if (!heading && !underline) {
      previous = /^(?: {4}|\t| {0,3}(?:>|[-*+]\s|\d+\.\s))/.test(line)
        ? ''
        : line.trim();
      continue;
    }
    const rank =
      heading?.[1].length ?? (line.trimStart().startsWith('=') ? 1 : 2);
    const raw = heading
      ? (heading[2] ?? '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '')
      : previous;
    previous = '';
    if (rank >= level) continue;
    const text = titleText(raw);
    if (!text) continue;
    title = text;
    level = rank;
    if (level === 1) break;
  }
  return title;
}
