import { globalStyle, style } from "@vanilla-extract/css";
import { vars } from "./theme.css";

// 文字を大きめに、押す所を広めに取る（らくらくスマートフォンなど）。JavaScript には頼らない
globalStyle("*, *::before, *::after", {
  boxSizing: "border-box",
});

globalStyle("html", {
  WebkitTextSizeAdjust: "100%",
});

globalStyle("body", {
  margin: 0,
  fontFamily: vars.fontFamily.sans,
  fontSize: vars.fontSize.base,
  lineHeight: 1.7,
  backgroundColor: vars.color.background,
  color: vars.color.text,
});

export const header = style({
  backgroundColor: vars.color.surface,
  borderBottom: `1px solid ${vars.color.border}`,
  padding: `${vars.space.sm} ${vars.space.md}`,
});

export const brand = style({
  margin: 0,
  fontSize: vars.fontSize.base,
  fontWeight: 700,
});

export const main = style({
  maxWidth: "480px",
  margin: "0 auto",
  padding: `${vars.space.lg} ${vars.space.md}`,
});

export const heading = style({
  margin: `0 0 ${vars.space.md}`,
  fontSize: vars.fontSize.lg,
  lineHeight: 1.4,
});

export const lead = style({
  margin: `0 0 ${vars.space.lg}`,
  color: vars.color.textMuted,
});

export const field = style({
  display: "block",
  marginBottom: vars.space.lg,
});

export const label = style({
  display: "block",
  marginBottom: vars.space.xs,
  fontWeight: 700,
});

export const input = style({
  display: "block",
  width: "100%",
  minHeight: "48px",
  padding: `${vars.space.sm} ${vars.space.md}`,
  // 16px より小さいと、iOS は入力のときに拡大する
  fontSize: vars.fontSize.base,
  fontFamily: "inherit",
  color: vars.color.text,
  backgroundColor: vars.color.surface,
  border: `2px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  selectors: {
    "&:focus": {
      outline: `3px solid ${vars.color.focus}`,
      outlineOffset: "1px",
      borderColor: vars.color.primary,
    },
  },
});

export const button = style({
  display: "block",
  width: "100%",
  minHeight: "48px",
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.base,
  fontFamily: "inherit",
  fontWeight: 700,
  color: vars.color.primaryText,
  backgroundColor: vars.color.primary,
  border: "none",
  borderRadius: vars.radius.md,
  cursor: "pointer",
  selectors: {
    "&:focus": {
      outline: `3px solid ${vars.color.focus}`,
      outlineOffset: "2px",
    },
    "&:disabled": {
      opacity: 0.65,
      cursor: "wait",
    },
  },
});

export const passkeySection = style({
  marginBottom: vars.space.lg,
});

export const divider = style({
  display: "flex",
  alignItems: "center",
  gap: vars.space.sm,
  marginTop: vars.space.lg,
  color: vars.color.textMuted,
  fontSize: vars.fontSize.sm,
  selectors: {
    "&::before, &::after": {
      content: '""',
      flex: 1,
      height: "1px",
      backgroundColor: vars.color.border,
    },
  },
});

export const alert = style({
  margin: `${vars.space.md} 0 0`,
  color: vars.color.text,
  fontSize: vars.fontSize.sm,
});

export const list = style({
  listStyle: "none",
  padding: 0,
  margin: 0,
  display: "flex",
  flexDirection: "column",
  gap: vars.space.lg,
});

export const card = style({
  backgroundColor: vars.color.surface,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  padding: vars.space.md,
});

export const cardTitle = style({
  margin: `0 0 ${vars.space.xs}`,
  fontSize: vars.fontSize.base,
  fontWeight: 700,
});

export const meta = style({
  margin: `0 0 ${vars.space.md}`,
  color: vars.color.textMuted,
  fontSize: vars.fontSize.sm,
});

export const dangerForm = style({
  marginTop: vars.space.sm,
});

export const dangerButton = style({
  display: "block",
  width: "100%",
  minHeight: "48px",
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.base,
  fontFamily: "inherit",
  fontWeight: 700,
  color: "#b42318",
  backgroundColor: vars.color.surface,
  border: "2px solid #b42318",
  borderRadius: vars.radius.md,
  cursor: "pointer",
  selectors: {
    "&:focus": {
      outline: `3px solid ${vars.color.focus}`,
      outlineOffset: "2px",
    },
  },
});
