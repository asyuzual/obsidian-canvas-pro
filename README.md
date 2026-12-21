<h1 align="center">Canvas Pro</h1>
<h3 align="center">You’re already a pro.</h3>

<p align="center">Read, draw, organize, and study on your Obsidian Canvas.</p>
<p align="center">
  <a href="https://obsidian.md/plugins?id=canvas-lod">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/examples/languages/README.md">Try the sample canvases</a>
</p>

[![Canvas Pro — visual notes, annotations and active recall](docs/screenshots/hero.png)](https://github.com/user-attachments/assets/20faad41-c1c4-42fc-8bad-9d65902430a6)

**Latest release · [0.1.6](https://github.com/asyuzual/obsidian-canvas-pro/releases/tag/0.1.6)**

**Link to a card or embed it in a note.** Edit the original and the embed updates. You can also draw curved arrows directly on the board, reuse recent colors, and scan pinned headings in a parent canvas.

## Features

### Nested Canvas

Split large boards into child canvases. Pin important cards to the parent and navigate with breadcrumbs. Previews load when the child card comes into view and refresh when you save changes.

![Japanese learning canvas with pinned examples and breadcrumbs](docs/screenshots/nested-japanese.png)

<details>
<summary>How to use Nested Canvas</summary>

- **Create child canvas** or **Link existing canvas** from the bottom toolbar or command palette.
- The picker starts with recent canvases and others in the same folder. Type a name or path to search the vault, or enter `/` to list all canvases.
- Click the child title or arrow to open it in the current tab, even while pinned notes are loading.
- Select cards and click the pin beside Zen to show or hide them in the parent preview. The corner pin toggles individual cards.
- Use the breadcrumb or back arrow to return to your previous position and zoom.

![Pin controls in the child canvas](docs/screenshots/nested-pin-toolbar.png)

Parents share the same pins. For text cards and Markdown notes, the parent shows only the highest-level heading. If several headings share that level, the first one wins. Cards and notes without headings are hidden from the preview.

Previews are read-only. Common local images appear inline. Other pins show a reference or label. Pin individual cards to show group contents. Deeper canvases and external pages stay closed.

Without pins, only the title and open control appear. Only child entries created or linked through this feature show previews. Disabling the plugin leaves ordinary Canvas files and file cards.

</details>

<details>
<summary>Extract a selection into a child canvas</summary>

Finish editing and close other views of the source canvas. Select cards or a group, then choose **Extract selection to canvas** in the context menu. Review the edge counts and confirm the name.

- Groups include their contents.
- Internal edges move with the cards. Crossing edges stay in the parent and connect to the child entry. They keep their original endpoint IDs, direction, labels, and styles.
- Card ink and comments move with their cards. Ink drawn on the board stays there.

Canvas Pro checks the selection before moving it and verifies the child file again after saving the parent. **Undo restores the parent and keeps the child file.**

If saving is interrupted, check both files before retrying. If Canvas Pro reports a recovery copy, compare it with the current parent before continuing.

For a missing child, choose **Relink** or **Remove entry**. Removing an entry also deletes its attached edges after confirmation. The child file stays untouched.

[Chinese guide and compatibility report](docs/nested-canvas-report.zh-CN.md)

</details>

### Text-aware ink

Open **Drawing tools** to choose a pen, arrow, line, or eraser. Circles and underlines follow the words as you edit or resize a card.

| Underlines follow text | Circles follow wrapping |
| --- | --- |
| ![Underlining adapts to changes in text layout](docs/screenshots/text-aware-underline.gif) | ![Circles adapt to line breaks](docs/screenshots/text-aware-circle.gif) |

<details>
<summary>Try it in three steps</summary>

1. Type **the first draft** on a text card.
2. Click the pen, underline **first draft**, and press Esc.
3. Change the phrase to **first rough draft** or narrow the card. The mark follows the text.

**Arrows and lines.** Choose **Arrow** or **Line** and drag on the board. Drag the midpoint to bend the line. Double-click a curved line to show a handle on each segment. Drag a handle to add another bend, or double-click an interior point to remove it.

- Hold Cmd (Mac) or Ctrl (Windows/Linux) near a card edge to attach an endpoint. Hold Shift to draw horizontally or vertically.
- New lines use **Hand-drawn stroke** by default. Turn it off for a clean outline. Open **More** to choose the ends, change the dash pattern, straighten a line, or adjust the tangents with **Fine adjustment**.
- Lines from 0.1.6 keep their original look. To use the new brush on an older line, select it and turn **Hand-drawn stroke** off and back on.

Start a pen stroke on a card to make it move with the card. Start on the board to keep it there. New strokes that cross a card edge stay visible and can be erased from either side.

Strokes are saved in the canvas file and sync across open panes. A locked pane catches up when you unlock it. Use Canvas undo to restore an erased stroke.

</details>

### Active Recall & FSRS

Cover your highlights, reveal answers, and review directly on Canvas. Smart review uses local FSRS spaced repetition.

![Reveal highlighted answers directly on the canvas](docs/screenshots/active-recall.gif)

<details>
<summary>How to review</summary>

1. Highlight text with `==`, for example `==deadlock==`, and finish editing.
2. Select cards or a group, then click the book icon for **Smart review**. Without a selection, review follows the visible cards as you pan.
3. Click a blank to reveal its answer, then choose **Forgot** or **Remembered** to save progress.

Choose **Review highlights** from the context menu or run **Active Recall: review highlights** to practice all highlights regardless of schedule. Click again to cover the answer, reveal everything, skip, or press Esc to finish.

Review supports text cards, sticky notes, and Markdown file cards. Pen strokes and PDF annotations stay visible. Smart review checks for progress saved in other sessions before recording an answer.

In tables, Smart review uses the column heading and the other cells in the row to tell identical answers apart. Sorting rows keeps each question’s schedule. Editing the heading or question can start a new schedule.

Scheduling data and hashed prompt IDs are saved locally in `data.json`. The same highlight in a Markdown file shares progress across canvases. Renaming its source or changing the surrounding paragraph can create a new prompt.

</details>

### Readable zoom

Keep headings, lists, links, and images visible as you zoom out. Short and long notes use the same body text size at the same zoom.

| Zoomed-out overview | Closer view |
| --- | --- |
| ![Connected notes at overview zoom](docs/screenshots/readable-zoom-overview.png) | ![Connected notes at closer zoom](docs/screenshots/readable-zoom-detail.png) |

Run **Zoom to a readable text size** to enlarge the view around its center without rearranging your cards. When you edit a card, the rounded cursor adjusts to the zoom level and disappears when you select text.

### Zen mode

Focus on a card and its directly connected notes while the rest of the canvas dims.

![Move focus between connected cards](docs/screenshots/zen-mode.gif)

### More tools for everyday Canvas use

| Tool | What it does |
| --- | --- |
| **Card links & embeds** | Jump to a card or show its current contents in a note. |
| **Recent colors** | Reuse your last six colors across cards and groups. |
| **Mermaid** | Read flowcharts with pastel outlines, thicker lines, and larger labels. |
| **Tables** | Edit Markdown tables in place and toggle row and column headers independently. |
| **Sticky notes** | Drag colorful notes onto the board. |
| **Highlights & excerpts** | Highlight text or create a linked quote card. |
| **Comments** | Click an underlined passage to read or edit its comment in a side panel. |
| **Code blocks** | Detect the language and highlight code in cards and comments. |
| **Reverse arrow** | Flip a one-way arrow while keeping its label, color, and attachment points. |
| **Transparent cards** | Hide card borders and backgrounds. |
| **Copy & duplicate** | Reuse cards, annotations, and internal connections across canvases. |
| **Excalidraw (optional)** | Create and edit drawings without leaving the canvas. |

<details>
<summary>Watch the tools in action and learn how to use them</summary>

![Canvas editing tools in action](docs/screenshots/canvas-tools.gif)

**Card links & embeds.** Select one card and open its context menu.

- Choose **Copy link to card** and paste the link into a note or another card in the same vault. Follow it to open the canvas at that card.
- Choose **Copy embed link** on a text card and paste it into a note for a live, read-only preview. Click **Open original card** to edit the source. Groups support links only.
- Use **Extract selection to canvas** to move a linked card into a child canvas. Existing links and embeds follow the original. Duplicates get their own identity.

**Recent colors.** Open the color palette on a card or group to reuse a preset or custom color. Picking a color again moves it to the front.

**Mermaid.** Write a `mermaid` code block in a Canvas card. Canvas Pro styles supported flowcharts automatically, keeping color groups distinct and leaving your diagram source unchanged.

**Tables.** In Live Preview, place the cursor in a Canvas text card and click **Insert table** on the card toolbar. New 3 × 3 tables start without header styling. Existing tables keep their current appearance.

- Click a cell to toggle **Header row** and **Header column** independently on the toolbar. These settings apply to the first row and first column of that table.
- Use inline Markdown for **bold**, *italics*, `code`, and links. Select part or all of the text in a cell to toggle a highlight or add a comment.
- The table stays in Markdown. Header settings save with the card even when the text is unchanged. If you disable the plugin, Obsidian displays its usual header row.

**Sticky notes.** Click or drag the folded-corner icon in the bottom toolbar, or run **Add sticky note**. Change paper color with the card palette. Sticky notes remain standard text cards when the plugin is disabled.

**Highlights & excerpts.** Select text while editing a text card, sticky note, or Markdown file card. The highlighter toggles `==` around ordinary text and skips code. On a file card, highlighting edits the linked note. The quotation icon creates a linked snapshot.

Highlights have rounded ends and extend slightly past the first and last letters without changing line breaks. Dark cards use lemon yellow. Light cards and comments keep your theme’s highlight color.

**Comments.** Your existing margin notes now appear as comments. To add one, select text while editing a card and choose **Comment**. Write Markdown in Live Preview. Changes save automatically to the canvas file, even on cards linked to Markdown files.

- Click an underlined passage to open its comment. Click another to switch. If several comments overlap, choose one from the list.
- The sidebar stays open as you pan or zoom. In narrow panes it sits below the canvas.
- Click the speech bubble in the canvas header or run **Toggle comments** to browse all comments. Click a comment’s quote to return to the passage.
- Press `Esc` in the editor to save and close. To remove a comment, choose **… → Delete comment**.
- If Canvas Pro can’t locate the original passage, use the card’s speech bubble to find the comment.

If another pane changed the same comment, Canvas Pro keeps your draft open so you can copy it before closing.

**Code blocks.** Leave the language blank after the opening backticks. Canvas Pro detects 13 languages locally and highlights the code without changing your Markdown. If the guess is wrong, choose a language in the block while editing. This adds the language tag and supports undo. Existing tags take priority.

**Reverse arrow.** Select a single one-way connection and choose **Line direction → Reverse arrow**. Undo restores its previous direction.

**Zen.** Select cards or groups and click **Zen** on the floating toolbar. The selection, group contents, and directly connected cards stay clear. Click another card to change focus. Click empty space to finish editing without leaving Zen. Press Esc or Enter outside the editor to exit. If reviewing, Esc first ends the review. The command **Toggle Zen focus** can be assigned a hotkey.

**Transparent cards.** Select cards and click the dashed square, or use **Hide border and background** / **Restore border and background**. Group outlines and connections stay visible.

**Copy & duplicate.** Finish drawing or editing first. Use **Duplicate** for copies on the same board. Use **Copy card** or the command **Copy selected cards**, then paste with Ctrl/Cmd+V on another canvas in the same vault. Card ink, comments, and internal connections travel with the selection. Board ink stays put. File cards and embedded drawings still reference their original files.

**Excalidraw.** Enable the Excalidraw community plugin. In **Settings → Canvas Pro**, turn on **Show Excalidraw drawing button** to add the shapes icon to the bottom toolbar. It’s off by default. Click the icon with nothing selected to create a drawing card, or select a text or Markdown card to embed a drawing. If the card already contains a drawing, the button opens it. Click **Done** to save.

With the button hidden, select a drawing card or a card containing a drawing and run **Edit existing drawing (Excalidraw)** from the command palette. Canvas Pro’s pen, arrows, and lines work independently.

</details>

## Installation

Requires Obsidian **1.8.7 or later on desktop**.

[Open Canvas Pro in the community plugin directory](https://obsidian.md/plugins?id=canvas-lod), or search for **Canvas Pro** in **Settings → Community plugins → Browse**. If the directory still shows its former name, search for **Canvas in Flow**.

<details>
<summary>Manual installation or update</summary>

Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/asyuzual/obsidian-canvas-pro/releases/latest). Place them in `.obsidian/plugins/canvas-lod/` inside your vault. Restart Obsidian and enable the plugin.

**Upgrading from Canvas in Flow?** The plugin ID remains `canvas-lod`. Update the existing plugin to keep boards, shortcuts, and review history. Replace only the three plugin files during manual updates. Keep `data.json` for your settings and review history.

</details>

## Sample canvases

Try the [Japanese and French sample boards](docs/examples/languages/README.md) in a separate vault.

![Language learning overview with nested canvases](docs/screenshots/nested-languages.png)

## Privacy & compatibility

Review scheduling runs locally. Canvas files store ink, drawn lines and arrows, comments, table header settings, card IDs, and nested canvas metadata. Recent colors, the Excalidraw button preference, and a lookup table for linked cards stay on this device. Lines and arrows use Excalidraw’s bundled drawing and math libraries. The separate Excalidraw plugin is optional. The interface supports English and Chinese.

When you link or relink a child canvas, typing in the picker lists vault files once per dialog to find `.canvas` paths. The search does not read file contents.

Canvas Pro writes to the clipboard when you copy cards, links, embeds, lines, arrows, recovered comments, or diagnostics. When you paste on the board, it checks the pasted text for a Canvas Pro line or arrow. Obsidian handles other pastes.

<details>
<summary>Technical notes and troubleshooting</summary>

Canvas Pro checks each feature independently. If proportional zoom cannot start, Obsidian uses its default zoom. Copy and Duplicate also work independently. On large boards, ink updates and duplication avoid unnecessary full-board scans.

If Live Preview is unavailable, comments remain editable as plain Markdown. Ambiguous or very large code blocks may stay uncolored.

If something stops working, run **Probe the open canvas** to review zoom, visible card counts, and feature availability. Choose **Copy report** to copy the details.

</details>

## Releases & development

[Release notes](https://github.com/asyuzual/obsidian-canvas-pro/releases) · [MIT License](LICENSE)

<details>
<summary>Build, test, and contribute</summary>

### Install from source

Requires Obsidian **1.8.7 or later on desktop**, plus Node.js and npm to build the plugin.

1. From the project directory, run `npm ci`, then `npm run build`.
2. In your vault, create the folder `.obsidian/plugins/canvas-lod/` and from the generated `dist/` folder copy `main.js`, `manifest.json`, and `styles.css` into it.
3. Restart Obsidian and enable **Canvas Pro** under **Settings → Community plugins**.

### Development

`npm run build` produces the bilingual release. For the original command labels, run `npm run build:personal` and use the three plugin files in `dist/personal/`.

Run `npm run dev` to rebuild on save, `npm test` to run the tests, and `npm run lint` to check formatting and style.

#### Reproduce checks

- See the [architecture guide (中文)](docs/architecture.zh-CN.md) for module responsibilities. Run `node tools/architecture.mjs --check` to check dependencies or `node tools/architecture.mjs card-editors view-sync` to inspect a module. `npm test` includes the dependency checks.
- See the [code audit and benchmark results (中文)](docs/code-audit.zh-CN.md) for the workloads, assumptions and limits of the checks.
- Run the generated tests with `FC_RUNS=5000 FC_SEED=12122026 npm test`. Replay a failing property with its reported seed and path, for example by setting `FC_SEED` and `FC_PATH` when running `node --test --test-name-pattern="…" test-dist/<file>.test.mjs` after a test build.
- Compare two source trees with `node tools/bench.mjs ../baseline` and `node tools/legacy-bench.mjs ../baseline`. The baseline directory must contain the previous `src/`. The scripts check results before comparing timings and use simulated host objects.
- To check the mathematical models, install `z3-solver==5.5.0.0` in a Python environment and run `python3 tools/prove.py`. The models cover specific invariants under explicit assumptions. Host behavior still requires testing in Obsidian.

Keep the version in `manifest.json`, `package.json`, and the root package in `package-lock.json` in sync. Add the version and its minimum Obsidian version to `versions.json`. Pushing a matching annotated Git tag triggers the release workflow, which tests, builds, and publishes the plugin with the tag message as its release notes.

</details>
