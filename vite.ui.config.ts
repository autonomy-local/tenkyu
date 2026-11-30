// サーバー側で返す画面（src/ui/）のスタイルを、vanilla-extract から書き出す。
// `pnpm run build:ui` で、src/ui/styles/*.css.ts を .css に書き出し（dist/ui/）、
// その中身とクラス名を src/ui/generated/styles.ts に入れる。Worker はその TS を読むだけで、
// wrangler の側にプラグインは要らない。実行時の JavaScript もない
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { vanillaExtractPlugin } from "@vanilla-extract/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const outDir = resolve(__dirname, "dist/ui");
const generated = resolve(__dirname, "src/ui/generated/styles.ts");

const writeModule = (): Plugin => ({
  name: "tenkyu-ui-styles-module",
  apply: "build",
  async closeBundle() {
    const files = readdirSync(outDir);
    const cssFile = files.find((f) => f.endsWith(".css"));
    if (!cssFile) throw new Error("dist/ui に .css が書き出されていない");
    // Vite が付ける目印のコメントは要らないので外す
    const css = readFileSync(join(outDir, cssFile), "utf8")
      .replace(/\/\*\$vite\$:\d+\*\//g, "")
      .trim();
    const classes: Record<string, unknown> = {
      ...(await import(pathToFileURL(join(outDir, "styles.js")).href)),
    };
    for (const [name, value] of Object.entries(classes)) {
      if (typeof value !== "string") delete classes[name];
    }
    const body = [
      "// 生成物。src/ui/styles/*.css.ts から `pnpm run build:ui` で作る。手で直さない",
      "",
      `export const stylesheet = ${JSON.stringify(css)};`,
      "",
      `export const classes = ${JSON.stringify(classes, null, 2)} as const;`,
      "",
    ].join("\n");
    writeFileSync(generated, body);
  },
});

export default defineConfig({
  plugins: [vanillaExtractPlugin(), writeModule()],
  build: {
    outDir,
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, "src/ui/styles/index.css.ts"),
      formats: ["es"],
      fileName: () => "styles.js",
      cssFileName: "styles",
    },
  },
});
