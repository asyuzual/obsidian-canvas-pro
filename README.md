<h1 align="center">Canvas Pro</h1>
<h3 align="center">You’re already a pro.</h3>

<p align="center">Read, draw, organize, and study on your Obsidian Canvas.</p>
<p align="center">Free &amp; open source · Desktop · Local-first</p>
<p align="center">
  <a href="https://obsidian.md/plugins?id=canvas-lod">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/examples/languages/README.md">Try the sample canvases</a>
</p>

![Canvas Pro — visual notes, annotations and active recall](docs/screenshots/hero.png)

**Latest release · [0.1.2](https://github.com/asyuzual/obsidian-canvas-pro/releases/tag/0.1.2)**

Write margin notes in Live Preview, highlight code automatically, and reverse an arrow from the existing direction menu. Nested Canvas adds extra checks when moving cards between boards.

## Features

### Nested Canvas

Split large boards into child canvases. Pin important cards to the parent and navigate with breadcrumbs. Previews update when the source is saved.

![Japanese learning canvas with pinned examples and breadcrumbs](docs/screenshots/nested-japanese.png)

<details>
<summary>How to use Nested Canvas</summary>

- **Create child canvas** or **Link existing canvas** from the bottom toolbar or command palette.
- Click the child title or arrow to open it in the current tab, even while pinned notes are loading.
- Select cards and click the pin beside Zen to show or hide them in the parent preview. The corner pin toggles individual cards.
- Use the breadcrumb or back arrow to return to your previous position and zoom.

![Pin controls in the child canvas](docs/screenshots/nested-pin-toolbar.png)

Parents share the same pins. Read-only previews show text and Markdown as plain text, common local raster images inline, and other content as a reference or label. Deeper canvases and external pages are not rendered in the preview. Pin individual cards to show group contents.

Without pins, only the title and open control appear. Only child entries created or linked through this feature show previews. Disabling the plugin leaves ordinary Canvas files and file cards.

</details>

<details>
<summary>Extract a selection into a child canvas</summary>

Finish editing and close other views of the source canvas. Select cards or a group, then choose **Extract selection to canvas** in the context menu. Review the edge counts and confirm the name.

- Groups include their contents.
- Internal edges move with the cards. Crossing edges stay in the parent and connect to the child entry. They keep their original endpoint IDs, direction, labels, and styles.
- Card ink and margin notes move with their cards. Ink drawn on the board stays there.

Canvas Pro checks the selection before moving it and verifies the child file again after saving the parent. **Undo restores the parent and keeps the child file.**

If saving is interrupted, check both files before retrying. If Canvas Pro reports a recovery copy, compare it with the current parent before continuing.

For a missing child, choose **Relink** or **Remove entry**. Removing an entry also deletes its attached edges after confirmation. The child file stays untouched.

[Chinese guide and compatibility report](docs/nested-canvas-report.zh-CN.md)

</details>

### Text-aware ink

Draw on the canvas or directly on text. Circles and underlines follow the words as you edit or resize a card.

| Underlines follow text | Circles follow wrapping |
| --- | --- |
| ![Underlining adapts to changes in text layout](docs/screenshots/text-aware-underline.gif) | ![Circles adapt to line breaks](docs/screenshots/text-aware-circle.gif) |

<details>
<summary>Try it in three steps</summary>

1. Type **the first draft** on a text card.
2. Click the pen, underline **first draft**, and press Esc.
3. Change the phrase to **first rough draft** or narrow the card. The mark follows the text.

A sketch attached to a card moves with it. Ink between cards stays on the board. Strokes are saved in the Canvas file and sync across open panes. Use the eraser to remove them, or Canvas undo to restore them.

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
| **Sticky notes** | Drag colorful notes onto the board. |
| **Highlights & excerpts** | Highlight text or create a linked quote card. |
| **Margin notes** | Write Markdown beside a passage with Live Preview. |
| **Code blocks** | Detect the language and highlight code in cards and margin notes. |
| **Reverse arrow** | Flip a one-way arrow while keeping its label, color, and attachment points. |
| **Transparent cards** | Hide card borders and backgrounds. |
| **Copy & duplicate** | Reuse cards, annotations, and internal connections across canvases. |
| **Excalidraw** | Create and edit drawings on the board or inside cards. |

<details>
<summary>Watch the tools in action and learn how to use them</summary>

![Canvas editing tools in action](docs/screenshots/canvas-tools.gif)

**Sticky notes.** Click or drag the folded-corner icon in the bottom toolbar, or run **Add sticky note**. Change paper color with the card palette. Sticky notes remain standard text cards when the plugin is disabled.

**Highlights & excerpts.** Select text while editing a text card, sticky note, or Markdown file card. The highlighter toggles `==` around ordinary text and skips code. On a file card, highlighting edits the linked note. The quotation icon creates a linked snapshot.

**Margin notes.** Select a passage and click the speech bubble. Write lists, links, highlights, or math in Live Preview. Expand a long quote with the chevron. The note stays on this card in the canvas file, even when the card links to a Markdown file.

- Click the checkmark, press `Cmd/Ctrl+Enter`, or click away to save. Press `Esc` to cancel.
- Click the bubble on the card to reopen your notes. If another pane changed the same note, your draft stays open so you can copy it.

**Code blocks.** Leave the language blank after the opening backticks. Canvas Pro detects 13 languages locally and highlights the code without changing your Markdown. If the guess is wrong, choose a language in the block while editing. This adds the language tag and supports undo. Existing tags take priority.

**Reverse arrow.** Select a single one-way connection and choose **Line direction → Reverse arrow**. Undo restores its previous direction.

**Zen.** Select cards or groups and click **Zen** on the floating toolbar. The selection, group contents, and directly connected cards stay clear. Click another card to change focus. Click empty space to finish editing without leaving Zen. Press Esc or Enter outside the editor to exit. If reviewing, Esc first ends the review. The command **Toggle Zen focus** can be assigned a hotkey.

**Transparent cards.** Select cards and click the dashed square, or use **Hide border and background** / **Restore border and background**. Group outlines and connections stay visible.

**Copy & duplicate.** Finish drawing or editing first. Use **Duplicate** for copies on the same board. Use **Copy card** or the command **Copy selected cards**, then paste with Ctrl/Cmd+V on another canvas in the same vault. Card ink, margin notes, and internal connections travel with the selection. Board ink stays put. File cards and embedded drawings still reference their original files.

**Excalidraw.** Enable the optional Excalidraw community plugin. Click the shapes icon with a text or Markdown card selected to embed a drawing inside the card, or clear the selection to create a separate drawing card. Click **Done** to save. Select the drawing card and click the icon to edit it again. If the editor cannot start and a drawing file already exists, check the notification for its location.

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

Review scheduling runs locally. Ink, margin notes, and nested canvas metadata are stored in local Canvas files. Excalidraw is optional. The interface supports English and Chinese.

<details>
<summary>Technical notes and troubleshooting</summary>

Canvas Pro checks each feature independently. If proportional zoom cannot start, Obsidian uses its default zoom. Copy and Duplicate also work independently. On large boards, ink updates and duplication avoid unnecessary full-board scans.

If Live Preview is unavailable, margin notes remain editable as plain Markdown. Ambiguous or very large code blocks may stay uncolored.

If something stops working, run **Probe the open canvas** to copy a report with zoom, visible card counts, and feature availability.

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

- Run the generated tests with `FC_RUNS=5000 FC_SEED=12122026 npm test`. Replay a failing property with its reported seed and path, for example by setting `FC_SEED` and `FC_PATH` when running `node --test --test-name-pattern="…" test-dist/<file>.test.mjs` after a test build.
- Compare two source trees with `node tools/bench.mjs ../baseline` and `node tools/legacy-bench.mjs ../baseline`. The baseline directory must contain the previous `src/`. The scripts check results before comparing timings and use simulated host objects.
- To check the mathematical models, install `z3-solver==5.5.0.0` in a Python environment and run `python3 tools/prove.py`. The models cover specific invariants under explicit assumptions. Host behavior still requires testing in Obsidian.

Keep the version in `manifest.json`, `package.json`, and the root package in `package-lock.json` in sync. Add the version and its minimum Obsidian version to `versions.json`. Pushing a matching annotated Git tag triggers the release workflow, which tests, builds, and publishes the plugin with the tag message as its release notes.

</details>

