# Canvas LOD (working name)

Keeps Obsidian canvas cards readable when zoomed out: titles (and later summaries) stay visible, like Heptabase.

Status: scaffolding. The only command so far is **Probe the open canvas**, which copies a report about the canvas internals to the clipboard. Design doc: https://claude.ai/artifact/3AQHRp54meei1rLtxcbVGr

## Develop

```sh
npm install
npm run dev     # rebuilds main.js on save
npm run lint    # Google TypeScript style (gts)
npm run fix     # auto-format
npm test
npm run build
```

To try it in Obsidian, link this folder into a test vault:

```sh
ln -s ~/Developer/canvas-lod <vault>/.obsidian/plugins/canvas-lod
```

## Release

Same as Better Folder Notes: bump `version` in `manifest.json` and `package.json`, add it to `versions.json`, then push a matching annotated tag (`git tag -a 0.0.2 -m "notes"`). GitHub Actions lints, tests, builds, attests and publishes the release.
