// ログイン画面のパスキー用 Solid 部品をビルドし、src/ui/generated/passkey-login.ts に書き出す。
// `/auth/login` だけで `<script type="module">` として埋め込み、他の画面には読み込まない。
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import solid from "@solidjs/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const outDir = resolve(import.meta.dirname, "dist/ui-client");
const generated = resolve(
  import.meta.dirname,
  "src/ui/generated/passkey-login.ts",
);

const writeModule = (): Plugin => ({
  name: "tenkyu-ui-passkey-module",
  apply: "build",
  generateBundle(_options, bundle) {
    const chunk = Object.values(bundle).find(
      (item) => item.type === "chunk" && item.isEntry,
    );
    if (chunk?.type !== "chunk") {
      throw new Error("passkey-login の JS チャンクが生成されていない");
    }
    const js = chunk.code
      // インライン <script> 内で閉じタグとして解釈されないようにする
      .replace(/<\/script/gi, "<\\/script")
      .trim();
    const body = [
      "// 生成物。src/ui/client/passkey-login.tsx から `pnpm run build:ui` で作る。手で直さない",
      "",
      `export const passkeyLoginScript = ${JSON.stringify(js)};`,
      "",
    ].join("\n");
    writeFileSync(generated, body);
  },
});

export default defineConfig({
  plugins: [solid(), writeModule()],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(import.meta.dirname, "src/ui/client/passkey-login.tsx"),
      output: {
        entryFileNames: "passkey-login.js",
        format: "es",
        codeSplitting: false,
      },
    },
  },
});
