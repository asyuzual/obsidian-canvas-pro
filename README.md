# Canvas in Flow

Read, edit, and draw on the same Obsidian canvas. Zoom out to see how your cards fit together, then zoom back in and pick up the sentence you were writing. You can draw right on the text, and your marks follow the words as you edit.

| The board at 21% zoom | The selected card up close |
| --- | --- |
| ![Connected lecture notes with the middle card selected](docs/screenshots/board-overview.png) | ![The selected card enlarged for reading, with its original paragraphs and an incoming arrow](docs/screenshots/card-close-up.png) |

## What's new in 0.0.8

Hover over the sticky note, pen, eraser, Excalidraw, or Smart review icon on the bottom toolbar. The icon lifts and casts a shadow just like the built-in Canvas tools. The button stays in place, and selected tools keep their active color.

[Release notes and downloads](https://github.com/menomemo/obsidian-canvas-in-flow/releases/tag/0.0.8) · [All changes since 0.0.7](https://github.com/menomemo/obsidian-canvas-in-flow/compare/0.0.7...0.0.8)

## What's new in 0.0.7

- **[Sticky notes](#add-a-sticky-note)** — Drag the folded-corner icon from the bottom toolbar onto the canvas. Pick a paper color from the card palette.
- **[Transparent cards](#make-card-backgrounds-transparent)** — Select one or more cards and click the dashed square to hide their borders and backgrounds. Click again to restore them.
- **[Zen](#focus-with-zen)** — Focus on selected cards and their neighbors. Clicking empty space ends editing and keeps Zen on. Press `Esc` or `Enter` outside the editor to leave.
- **[Text selection tools](#work-with-a-selection)** — Select text while editing to highlight it, turn it into a linked quote card, or leave a margin note.
- **[Active Recall](#review-highlights-in-place)** — Cover highlights on the canvas and click to reveal each answer. Use the book icon for Smart review, which schedules practice locally with FSRS.

### Fixes

- If a margin note changes elsewhere, your draft stays open so you can copy it.
- Selecting across two highlights no longer merges them into one review item.
- Review stays on your selected cards after an undo. Pressing `Esc` in a sidebar input leaves the review open.
- On large canvases, moving the eraser over an unmarked card no longer triggers a full scan of the board at every step.
- **Duplicate** checks that the new cards and their connections are in place. If only some were created, undo the change before trying again.
- If one pane fails to sync ink, the other panes still receive it. On a card you're editing, incoming strokes appear when you leave edit mode.
- If the Excalidraw editor has to close and the original drawing can't be saved, the plugin tries to save a recovery copy. If that fails too, click **Retry save** before quitting Obsidian.

[0.0.7 release notes](https://github.com/menomemo/obsidian-canvas-in-flow/releases/tag/0.0.7) · [All changes since 0.0.6](https://github.com/menomemo/obsidian-canvas-in-flow/compare/0.0.6...0.0.7)

## Try it on one card

1. Open a canvas and type **the first draft** on a text card.
2. Click the pen on the Canvas toolbar, underline **first draft**, then press Esc to put the pen away.
3. Edit the phrase to read **first rough draft**. The underline stretches to include *rough*. Make the card narrow enough to wrap the phrase and the underline splits across the two lines.

Circles follow text the same way. You can also sketch in a card margin or on the canvas between cards. A sketch on a card travels with it. A sketch in the space between cards stays where you drew it. These strokes are saved in the canvas file. To remove one, use the eraser. Canvas undo brings it back.

| After inserting a character inside a circle | After narrowing the card |
| --- | --- |
| ![A red pen circle around the edited phrase in the first paragraph](docs/screenshots/circle-edit.png) | ![The circle splits around the same phrase where it wraps onto a second line](docs/screenshots/circle-wrap.png) |

## Add a sticky note

Click the folded-corner button beside the pen on the bottom Canvas toolbar to add a yellow sticky note in the center of your view. You can also drag it to a spot on the board, or run **Add sticky note** from the command palette. Press Esc during a drag to cancel.

Start typing straight away. Use the card palette to change the paper color. Sticky notes are standard Canvas text cards stored in the canvas file, so you can move, resize, connect and edit them even with the plugin disabled. Hiding the border and background also hides the paper and its shadow. Restore them to see the same paper color again.

## Work with a selection

Double-click a text card, sticky note or Markdown file card to edit it, then select some text. Three icons appear by the selection, including in Zen.

- The highlighter adds or removes `==` around the selection. A file card edits its linked Markdown file.
- The quotation marks copy the selection into a new card with a two-way connection to the original. The quote is a snapshot.
- The speech bubble opens a margin note. Click the checkmark or click away to save. Esc cancels. Reopen saved notes from the small bubble inside the card. The quote and comment are stored on that card in the canvas file. If the note changes elsewhere while you edit it, your draft stays open so you can copy it before reopening the updated note.

## Review highlights in place

Wrap a word or phrase in double equals signs, such as `==deadlock==`, then finish editing. You can use text cards, sticky notes and Markdown file cards. Pen strokes and PDF annotations stay visible.

- Select one or more cards, or a group. With no selection, review starts on the cards in view and follows you as you pan.
- Click the **book with a checkmark** on the bottom toolbar for **Smart review**. To practice all highlights regardless of progress, right-click your selection and choose **Review highlights**, or run **Active Recall: review highlights**.
- Click a blank to reveal it and click again to cover it. After revealing a single answer, you can choose **Forgot** or **Remembered**. Only this feedback saves progress. You can also reveal everything, skip a prompt or press Esc to finish.

Smart review uses FSRS locally to choose which highlights to cover. The plugin stores hashed prompt IDs and scheduling data in its own `data.json`. It does not save a copy of the text or send it to a model. A highlight in the same Markdown note shares progress across canvases. Renaming its source file or changing the surrounding paragraph can make it a new prompt.

## Focus with Zen

Select a card, several cards or a group, then click **Zen** at the right end of the floating toolbar. The floating toolbar, side controls and bottom toolbar disappear. The selection, the contents of selected groups and directly connected cards stay clear. Click a dimmed card to move focus without bringing the controls back.

Click empty space to finish editing or clear the selection. Zen keeps the last cards in focus, even as you pan or zoom. Click another card to change focus.

Press **Esc** or **Enter** on the canvas to leave Zen. While editing, Enter inserts a newline and Esc finishes the edit. If a review is open, Esc closes the review first. Outside Zen, Enter keeps its usual behavior.

You can also right-click a selection and choose **Zen**, or assign a hotkey to **Toggle Zen focus**.

## Read across cards

Zoom out and each card keeps its layout, including headings, lists, links, and images. Short notes and long notes use the same body size at the same zoom. Double-click into a card to edit at that size.

When the whole board fits on screen but the text is too small, open the command palette and run **Zoom to a readable text size**. It zooms the view around its center, keeping the spacing between cards.

**Independent Canvas features**

Canvas in Flow checks each feature separately on every open canvas. If proportional zoom can't start, Obsidian uses its default zoom and you can keep drawing on cards. **Copy card** also works independently of **Duplicate**, so you can still copy a card to another canvas when duplication is unavailable.

**Working with large canvases**

When you move or resize a card, Canvas in Flow no longer scans the whole board for ink on each save. If you duplicate three cards, the plugin checks just those three copies for annotations.

## Make card backgrounds transparent

Select one or more cards and click the **dashed square** next to the color palette on the floating toolbar. The button lights up when the cards have transparent backgrounds. Click it again to restore the original colors and borders. Click an empty spot to clear the selection outline.

The right-click menu also offers **Hide border and background** and **Restore border and background**.

Canvas in Flow saves this choice on each card in the canvas file. Group outlines and connections stay visible. You can assign a hotkey to **Toggle borders and backgrounds on selected cards**.

## Copy and duplicate cards

To try a different layout without moving the originals, press Esc to stop drawing or editing text, then select your cards.

- **On the same canvas**, right-click your selection and choose **Duplicate**. The copies stay selected so you can drag them together.
- **To copy to another canvas**, right-click a card and choose **Copy card**. For several cards or a whole group, run **Copy selected cards** from the command palette.
- **To paste**, open the destination canvas in the same vault, click an empty spot, and press **⌘V** on Mac or **Ctrl+V** on Windows or Linux.

Card annotations and connections between selected cards come along. Ink on the canvas stays put. File cards and embedded drawings still point to the original files.

You can assign hotkeys to **Copy selected cards** and **Duplicate selected cards** in **Settings → Hotkeys**.

## Add an Excalidraw drawing

The pen works on its own. For diagrams you want to edit as shapes, enable the Excalidraw community plugin and click the shapes button on the Canvas toolbar.

- **Inside a card:** Select a text card or Markdown file card first. When you click **Done**, the drawing is embedded at the end of its text.
- **On the canvas:** Clear the selection first. Saving creates a separate drawing card in the center of your view.

Select the card and click the shapes button again to keep drawing.

The release follows your Obsidian language. Chinese interfaces use Chinese labels, and other languages use English.

## Install from source

Requires Obsidian **1.8.7 or later on desktop**, plus Node.js and npm to build the plugin.

1. From the project directory, run `npm ci`, then `npm run build`.
2. In your vault, create the folder `.obsidian/plugins/canvas-lod/` and from the generated `dist/` folder copy `main.js`, `manifest.json`, and `styles.css` into it.
3. Restart Obsidian and enable **Canvas in Flow** under **Settings → Community plugins**.

## Development

`npm run build` produces the bilingual release. For the original command labels, run `npm run build:personal` and use the three plugin files in `dist/personal/`.

Run `npm run dev` to rebuild on save, `npm test` to run the tests, and `npm run lint` to check formatting and style.

### Reproduce checks

- Run the generated tests with `FC_RUNS=5000 FC_SEED=12122026 npm test`. Replay a failing property with its reported seed and path, for example by setting `FC_SEED` and `FC_PATH` when running `node --test --test-name-pattern="…" test-dist/<file>.test.mjs` after a test build.
- Compare two source trees with `node tools/bench.mjs ../baseline` and `node tools/legacy-bench.mjs ../baseline`. The baseline directory must contain the previous `src/`. The scripts check results before comparing timings and use simulated host objects.
- To check the mathematical models, install `z3-solver==5.5.0.0` in a Python environment and run `python3 tools/prove.py`. The models cover specific invariants under explicit assumptions. Host behavior still requires testing in Obsidian.

If something stops working, run **Probe the open canvas** from the command palette. It copies the zoom level and visible card count, along with a list of features that are available, unsupported, or failed to start.

To publish a release, update the version in `manifest.json` and `package.json`, add the version and its minimum Obsidian version to `versions.json`, then push a matching annotated Git tag. The release workflow tests, builds, and publishes the plugin.
