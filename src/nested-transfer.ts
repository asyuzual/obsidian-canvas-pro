import type {TFile, Vault} from 'obsidian';
import type {CanvasData, CanvasFileData} from 'obsidian/canvas';
import {appendCards, existingChild} from './child-transfer';
import {
  entryFor,
  selected,
  type NativeCard,
  type NestedBoard,
} from './nested-board';
import {
  checkParentSource,
  createCheckedCanvas,
  replaceParent,
  sameData,
  sameGraph,
} from './nested-data';
import {extractPlan} from './nested-extract';
import {parentHistory} from './parent-history';

interface Parent {
  board: NestedBoard;
  file: TFile;
  vault: Pick<Vault, 'read' | 'create' | 'process' | 'getAbstractFileByPath'>;
  safe(): boolean;
  recover(path: string, snapshot: CanvasData): Promise<void>;
}

interface Move {
  selection: ReturnType<typeof captureSelection>;
  entry: CanvasFileData;
  origin: string;
  destination?: {file: TFile; card: NativeCard; open(): boolean};
}

export class ParentConflict extends Error {}
export class KeepBothFiles extends Error {
  constructor(readonly cause: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : 'Cannot safely undo child append',
    );
  }
}

/** Keep the direct selection separate from the cards inside its groups.
 * Expand once at capture and once at the child write. The parent import
 * also requires an exact graph match, including every group boundary. */
export function captureSelection(board: NestedBoard) {
  const direct = [...board.selection];
  const cards = selected(board, true);
  const members = new Set(cards);
  if (!cards.length || direct.some(card => !members.has(card)))
    throw Error('Missing selection');
  const current = () =>
    board.selection.size === direct.length &&
    direct.every(card => board.selection.has(card)) &&
    cards.every(card => !card.isEditing && board.nodes.get(card.id) === card);
  const sameMembers = () => {
    const active = selected(board, true);
    return (
      active.length === members.size && active.every(card => members.has(card))
    );
  };
  return {
    cards,
    ids: new Set(cards.map(card => card.id)),
    current,
    sameMembers,
  };
}

/** Only before the first write can we adopt a new stacking order. Keep that
 * exact order for both the plan and its rollback. Edge order stays strict. */
export function moveSnapshot(before: CanvasData, live: CanvasData) {
  if (sameData(live, before)) return before;
  if (!sameData(live.edges, before.edges) || !sameGraph(live, before))
    throw Error('Source changed');
  return structuredClone(live);
}

function revision(file: TFile) {
  const {
    path,
    stat: {mtime, size},
  } = file;
  return () =>
    file.path === path && file.stat.mtime === mtime && file.stat.size === size;
}

function parentWriter(host: Parent, disk: string, unchanged: () => boolean) {
  const {board, file, vault} = host;
  const path = file.path;
  const current = () => file.path === path && host.safe();
  return async (
    before: CanvasData,
    after: CanvasData,
    verifyChild?: () => Promise<void>,
    validMove?: () => boolean,
  ) => {
    if (!unchanged()) throw Error('Parent changed');
    const saveParent = parentHistory(board);
    await replaceParent(
      {
        current,
        read: () => board.getData(),
        begin: () => {
          board.requestPushHistory.run();
          if (!unchanged() || (validMove && !validMove()))
            throw Error('Source changed during history flush');
        },
        replace: data => board.importData(data, true),
        save: async restoring => {
          saveParent(restoring);
          await board.view.save();
          const saved = await vault.read(file);
          if (file.path !== path || vault.getAbstractFileByPath(path) !== file)
            throw Error('Parent replaced');
          return JSON.parse(saved) as CanvasData;
        },
        verifyChild,
        recover: snapshot => host.recover(path, snapshot),
        mayRestore: async written => {
          const latest = await vault.read(file);
          return latest === disk || sameData(JSON.parse(latest), written);
        },
      },
      before,
      after,
    );
  };
}

// A failed append can only be removed while the parent still holds all
// originals, on disk and in memory. Never delete a newly created canvas.
async function undoAppend(
  host: Parent,
  before: CanvasData,
  target: ReturnType<typeof existingChild>,
  original: string,
  appended: string,
  open: () => boolean,
) {
  const {board, file, vault} = host;
  const unchanged = revision(file);
  const safe = () =>
    unchanged() && host.safe() && !open() && sameData(board.getData(), before);
  if (!safe() || !sameData(JSON.parse(await vault.read(file)), before))
    throw Error('Check parent');
  await target.replace(appended, original, safe);
}

export type CanvasEdit = Move | {remove: CanvasData};

/** Both entry points have the same commit point: the parent and child
 * have been read back. UI updates and link relocation happen afterwards. */
export async function commitEdit(
  host: Parent,
  snapshot: CanvasData,
  edit: CanvasEdit,
) {
  const {board, file, vault} = host;
  const path = file.path;
  const unchanged = revision(file);
  const destination = 'destination' in edit ? edit.destination : undefined;
  const [disk, original] = await Promise.all([
    vault.read(file),
    destination && vault.read(destination.file),
  ]);
  if (!unchanged() || !host.safe()) throw Error('Parent changed');
  try {
    checkParentSource(disk, board.view.data, snapshot, board.data);
  } catch {
    throw new ParentConflict('Unsafe parent canvas');
  }
  const writeParent = parentWriter(host, disk, unchanged);
  if ('remove' in edit) {
    await writeParent(snapshot, edit.remove);
    return [];
  }
  const {entry, selection, origin} = edit;
  const current = () =>
    unchanged() &&
    selection.current() &&
    (!destination ||
      (destination.file.path === entry.file &&
        vault.getAbstractFileByPath(entry.file) === destination.file &&
        board.nodes.get(entry.id) === destination.card &&
        entryFor(destination.card)?.file === entry.file &&
        !destination.open()));
  if (!current()) throw Error('Selection changed');
  const before = moveSnapshot(snapshot, board.getData());
  const plan = extractPlan(
    before,
    selection.ids,
    entry,
    path,
    !!destination,
    origin,
  );
  const commit = async (verify: () => Promise<void>) => {
    if (!current()) throw Error('Source changed');
    await writeParent(before, plan.parent, verify, current);
    return plan.child.nodes;
  };
  if (!destination) {
    if (!selection.sameMembers()) throw Error('Selection changed');
    const verify = await createCheckedCanvas(
      vault,
      entry.file,
      JSON.stringify(plan.child, null, '\t'),
    );
    return commit(verify);
  }

  if (original === undefined) throw Error('Missing child');
  const target = existingChild(vault, destination.file, entry.file);
  const data = appendCards(original, plan.child);
  await target.replace(
    original,
    data,
    () => current() && host.safe() && selection.sameMembers(),
  );
  try {
    const verify = () => target.verify(data);
    await verify();
    return await commit(verify);
  } catch (error) {
    try {
      await undoAppend(host, before, target, original, data, destination.open);
    } catch {
      throw new KeepBothFiles(error);
    }
    throw error;
  }
}
