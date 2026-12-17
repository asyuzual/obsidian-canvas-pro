import type {Text} from '@codemirror/state';
import {MAX_CODE} from './code-language';

// HyperMD exposes a line node for each delimiter. Let the host distinguish
// real fences from frontmatter, escaped Markdown and literal backticks.
interface SyntaxTree {
  length: number;
  iterate(options: {
    from: number;
    to: number;
    enter(this: void, node: {name: string; from: number; to: number}): void;
  }): void;
}

export interface Fence {
  header: number;
  from: number;
  source: string;
}

export function visibleFences(
  doc: Text,
  tree: SyntaxTree,
  viewport: {from: number; to: number},
) {
  const result: Fence[] = [];
  const margin = MAX_CODE + 128;
  const to = Math.min(tree.length, viewport.to + margin);
  let header: number | undefined;
  const finish = (end: number) => {
    if (header === undefined) return;
    const from = header + 1;
    if (
      end > from &&
      end >= viewport.from &&
      header <= viewport.to &&
      end - from <= MAX_CODE
    ) {
      result.push({header, from, source: doc.sliceString(from, end)});
    }
    header = undefined;
  };
  tree.iterate({
    from: Math.max(0, viewport.from - margin),
    to,
    enter(node) {
      if (node.name.includes('HyperMD-codeblock-begin')) {
        const line = doc.lineAt(node.from);
        header = /^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(line.text)
          ? line.to
          : undefined;
      } else if (
        header !== undefined &&
        node.name.includes('HyperMD-codeblock-end')
      ) {
        finish(doc.lineAt(node.from).from - 1);
      }
    },
  });
  // While typing there may not yet be a closing delimiter.
  if (to === doc.length) finish(to);
  return result;
}
