import type {NestedBoard} from './nested-board';
import {attempt} from './lifecycle';

type HistoryHost = Pick<
  NestedBoard,
  'data' | 'history' | 'requestPushHistory' | 'requestSave' | 'updateHistoryUI'
>;

/** Finish the native debounce before awaiting I/O. Only undo our own push
 * after a verified in-memory rollback. Keep any redo branch and any oldest
 * entry evicted at capacity, without copying the graphs themselves. */
export function parentHistory(board: HistoryHost) {
  let rollback: (() => void) | undefined;
  return (restoring = false) => {
    if (restoring) {
      board.requestSave(false);
      if (rollback) attempt('restore parent history', rollback);
      return;
    }
    const history = attempt('read parent history', () => board.history);
    const previous =
      history &&
      Array.isArray(history.data) &&
      Number.isInteger(history.current) &&
      history.current >= 0 &&
      history.current < history.data.length
        ? {index: history.current, entries: history.data.slice()}
        : undefined;
    board.requestSave();
    board.requestPushHistory.run();
    if (
      !history ||
      !previous ||
      !board.data ||
      history.current !== history.data.length - 1 ||
      history.data[history.current] !== board.data
    )
      return;
    const pushed = history.data.slice();
    // Refuse to restore an unfamiliar history layout or a mixed push.
    const offset = previous.index + 2 - pushed.length;
    if (
      offset < 0 ||
      offset > 1 ||
      !pushed
        .slice(0, -1)
        .every((item, i) => item === previous.entries[i + offset])
    )
      return;
    rollback = () => {
      if (
        board.history !== history ||
        history.current !== pushed.length - 1 ||
        history.data.length !== pushed.length ||
        !pushed.every((entry, i) => history.data[i] === entry)
      )
        return;
      history.data.splice(0, pushed.length, ...previous.entries);
      history.current = previous.index;
      board.updateHistoryUI?.();
    };
  };
}
