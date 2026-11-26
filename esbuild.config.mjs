import { copyFile, mkdir } from "node:fs/promises";
import esbuild from "esbuild";

const mode = process.argv[2];

if (mode === "test") {
  await esbuild.build({
    entryPoints: [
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
  const release = mode === "release";
  const prod = release || mode === "production";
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
    outfile: release ? "dist/main.js" : "main.js",
  });
  if (prod) {
    await ctx.rebuild();
    await ctx.dispose();
    if (release) {
      await mkdir("dist", { recursive: true });
      for (const file of ["manifest.json", "styles.css"]) await copyFile(file, "dist/" + file);
    }
  } else {
    await ctx.watch();
  }
}
