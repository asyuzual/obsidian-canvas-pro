import { copyFile, mkdir } from "node:fs/promises";
import esbuild from "esbuild";

const mode = process.argv[2];

if (mode === "test") {
  await esbuild.build({
    entryPoints: [
      "src/card-actions.test.ts",
      "src/lifecycle.test.ts",
      "src/probe.test.ts",
      "src/viewport.test.ts",
      "src/native-zoom.test.ts",
      "src/ink-store.test.ts",
      "src/text-anchor.test.ts",
      "src/readable-zoom.test.ts",
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    outdir: "test-dist",
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
  });
} else {
  const release = mode === "production";
  const personal = mode === "personal";
  const prod = release || personal;
  const ctx = await esbuild.context({
    entryPoints: ["src/main.ts"],
    bundle: true,
    external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
    format: "cjs",
    target: "es2020",
    logLevel: "info",
    sourcemap: prod ? false : "inline",
    treeShaking: true,
    define: { BILINGUAL_RELEASE: String(release) },
    outfile: personal ? "dist/personal/main.js" : "main.js",
  });
  if (prod) {
    await ctx.rebuild();
    await ctx.dispose();
    const directory = personal ? "dist/personal" : "dist";
    await mkdir(directory, { recursive: true });
    if (release) await copyFile("main.js", "dist/main.js");
    for (const file of ["manifest.json", "styles.css"]) {
      await copyFile(file, directory + "/" + file);
    }
  } else {
    await ctx.watch();
  }
}
