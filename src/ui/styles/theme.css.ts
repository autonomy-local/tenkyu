import { createGlobalTheme } from "@vanilla-extract/css";

/**
 * 画面の色・余白・文字の決まり（デザイン・トークン）。
 * `:root` に CSS の変数として置き、各画面のスタイルは `vars` の型を通して使う。
 */
export const vars = createGlobalTheme(":root", {
  color: {
    background: "#f7f7f5",
    surface: "#ffffff",
    text: "#1f2328",
    textMuted: "#57606a",
    primary: "#0b5cad",
    primaryText: "#ffffff",
    border: "#c9ced4",
    focus: "#f2a900",
  },
  space: {
    xs: "4px",
    sm: "8px",
    md: "16px",
    lg: "24px",
    xl: "32px",
  },
  fontSize: {
    sm: "0.9375rem",
    base: "1.0625rem",
    lg: "1.375rem",
  },
  fontFamily: {
    sans: 'system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif',
  },
  radius: {
    md: "8px",
  },
});
