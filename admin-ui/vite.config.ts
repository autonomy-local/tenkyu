import solid from "@solidjs/vite-plugin";
import { vanillaExtractPlugin } from "@vanilla-extract/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [solid(), vanillaExtractPlugin()],
  // Worker は管理用のホスト名の /admin/* でだけ返す（src/admin/ui.ts の ADMIN_UI_BASE）
  base: "/admin/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
