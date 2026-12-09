# Canvas in Flow

Read, edit, and draw on the same Obsidian canvas. Zoom out to see how your cards fit together, then zoom back in and pick up the sentence you were writing. You can draw right on the text, and your marks follow the words as you edit.

| The board at 21% zoom | The selected card up close |
| --- | --- |
| ![Connected lecture notes with the middle card selected](docs/screenshots/board-overview.png) | ![The selected card enlarged for reading, with its original paragraphs and an incoming arrow](docs/screenshots/card-close-up.png) |

## Try it on one card

1. Open a canvas and type **the first draft** on a text card.
2. Click the pen on the Canvas toolbar, underline **first draft**, then press Esc to put the pen away.
3. Edit the phrase to read **first rough draft**. The underline stretches to include *rough*. Make the card narrow enough to wrap the phrase and the underline splits across the two lines.

Circles follow text the same way. You can also sketch in a card margin or on the canvas between cards. A sketch on a card travels with it. A sketch in the space between cards stays where you drew it. These strokes are saved in the canvas file. To remove one, use the eraser. Canvas undo brings it back.

| After inserting a character inside a circle | After narrowing the card |
| --- | --- |
| ![A red pen circle around the edited phrase in the first paragraph](docs/screenshots/circle-edit.png) | ![The circle splits around the same phrase where it wraps onto a second line](docs/screenshots/circle-wrap.png) |

## Read across cards

Zoom out and each card keeps its layout, including headings, lists, links, and images. Short notes and long notes use the same body size at the same zoom. Double-click into a card to edit at that size.

When the whole board fits on screen but the text is too small, open the command palette and run **Zoom to a readable text size**. It zooms the view around its center, keeping the spacing between cards.

**[New in 0.0.6](https://github.com/menomemo/obsidian-canvas-in-flow/releases/tag/0.0.6) · Independent Canvas features**

Canvas in Flow checks each feature separately on every open canvas. If proportional zoom can't start, Obsidian uses its default zoom and you can keep drawing on cards. **Copy card** also works independently of **Duplicate**, so you can still copy a card to another canvas when duplication is unavailable.

**Working with large canvases**

When you move or resize a card, Canvas in Flow no longer scans the whole board for ink on each save. If you duplicate three cards, the plugin checks just those three copies for annotations.

**Copy and duplicate cards**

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

If something stops working, run **Probe the open canvas** from the command palette. It copies the zoom level and visible card count, along with a list of features that are available, unsupported, or failed to start.

To publish a release, update the version in `manifest.json` and `package.json`, add the version and its minimum Obsidian version to `versions.json`, then push a matching annotated Git tag. The release workflow tests, builds, and publishes the plugin.
