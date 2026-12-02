import { style } from "@vanilla-extract/css";
import { vars } from "./styles/theme.css";

export const layout = style({
  minHeight: "100vh",
  display: "flex",
  flexDirection: "column",
});

export const header = style({
  backgroundColor: vars.color.surface,
  borderBottom: `1px solid ${vars.color.border}`,
  padding: `${vars.space.md} ${vars.space.lg}`,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
});

export const title = style({
  margin: 0,
  fontSize: vars.fontSize.xl,
  fontWeight: 600,
  color: vars.color.text,
});

export const badge = style({
  fontSize: vars.fontSize.xs,
  color: vars.color.primary,
  backgroundColor: vars.color.surfaceMuted,
  padding: `${vars.space.xs} ${vars.space.sm}`,
  borderRadius: vars.borderRadius.full,
  fontWeight: 500,
});

export const main = style({
  flex: 1,
  padding: vars.space.xl,
  maxWidth: "1200px",
  margin: "0 auto",
  width: "100%",
});

export const card = style({
  backgroundColor: vars.color.surface,
  borderRadius: vars.borderRadius.md,
  border: `1px solid ${vars.color.border}`,
  padding: vars.space.xl,
  boxShadow: "0 1px 3px 0 rgba(0, 0, 0, 0.05)",
});

export const cardTitle = style({
  marginTop: 0,
  marginBottom: vars.space.sm,
  fontSize: vars.fontSize.lg,
  color: vars.color.text,
});

export const cardDescription = style({
  margin: 0,
  fontSize: vars.fontSize.sm,
  color: vars.color.textMuted,
  lineHeight: 1.6,
});

export const form = style({
  display: "flex",
  flexDirection: "column",
  gap: vars.space.md,
  marginTop: vars.space.md,
});

export const modeGroup = style({
  display: "flex",
  gap: vars.space.lg,
  flexWrap: "wrap",
});

export const modeLabel = style({
  display: "inline-flex",
  alignItems: "center",
  gap: vars.space.xs,
  fontSize: vars.fontSize.sm,
  color: vars.color.text,
  cursor: "pointer",
});

export const searchRow = style({
  display: "flex",
  gap: vars.space.sm,
  flexWrap: "wrap",
});

export const input = style({
  flex: "1 1 260px",
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  color: vars.color.text,
  backgroundColor: vars.color.surface,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.sm,
  outline: "none",
});

export const button = style({
  padding: `${vars.space.sm} ${vars.space.lg}`,
  fontSize: vars.fontSize.sm,
  fontWeight: 600,
  color: "#ffffff",
  backgroundColor: vars.color.primary,
  border: "none",
  borderRadius: vars.borderRadius.sm,
  cursor: "pointer",
  selectors: {
    "&:hover:not(:disabled)": {
      backgroundColor: vars.color.primaryHover,
    },
    "&:disabled": {
      opacity: 0.6,
      cursor: "not-allowed",
    },
  },
});

export const alert = style({
  marginTop: vars.space.md,
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  color: vars.color.danger,
  backgroundColor: "#fef2f2",
  border: "1px solid #fecaca",
  borderRadius: vars.borderRadius.sm,
});

export const resultSection = style({
  marginTop: vars.space.lg,
  display: "flex",
  flexDirection: "column",
  gap: vars.space.md,
});

export const principalBox = style({
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.md,
  padding: vars.space.md,
  backgroundColor: vars.color.surfaceMuted,
});

export const principalIdRow = style({
  display: "flex",
  alignItems: "center",
  gap: vars.space.sm,
  marginBottom: vars.space.sm,
  flexWrap: "wrap",
});

export const mono = style({
  fontFamily: vars.fontFamily.mono,
  fontSize: vars.fontSize.sm,
  color: vars.color.text,
  wordBreak: "break-all",
});

export const table = style({
  width: "100%",
  borderCollapse: "collapse",
  backgroundColor: vars.color.surface,
  borderRadius: vars.borderRadius.sm,
  overflow: "hidden",
  fontSize: vars.fontSize.sm,
});

export const th = style({
  textAlign: "left",
  padding: `${vars.space.sm} ${vars.space.md}`,
  borderBottom: `1px solid ${vars.color.border}`,
  color: vars.color.textMuted,
  fontWeight: 600,
  fontSize: vars.fontSize.xs,
});

export const td = style({
  padding: `${vars.space.sm} ${vars.space.md}`,
  borderBottom: `1px solid ${vars.color.border}`,
  color: vars.color.text,
});

export const statusActive = style({
  display: "inline-block",
  padding: `2px ${vars.space.sm}`,
  borderRadius: vars.borderRadius.full,
  fontSize: vars.fontSize.xs,
  fontWeight: 500,
  color: "#166534",
  backgroundColor: "#dcfce7",
});

export const statusDisabled = style({
  display: "inline-block",
  padding: `2px ${vars.space.sm}`,
  borderRadius: vars.borderRadius.full,
  fontSize: vars.fontSize.xs,
  fontWeight: 500,
  color: vars.color.danger,
  backgroundColor: "#fee2e2",
});

export const nav = style({
  display: "flex",
  gap: vars.space.sm,
  marginBottom: vars.space.lg,
  flexWrap: "wrap",
});

export const navButton = style({
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  fontWeight: 600,
  color: vars.color.textMuted,
  backgroundColor: vars.color.surface,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.sm,
  cursor: "pointer",
});

export const navButtonActive = style({
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  fontWeight: 600,
  color: "#ffffff",
  backgroundColor: vars.color.primary,
  border: `1px solid ${vars.color.primary}`,
  borderRadius: vars.borderRadius.sm,
  cursor: "pointer",
});

export const filterGrid = style({
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
  gap: vars.space.md,
});

export const fieldGroup = style({
  display: "flex",
  flexDirection: "column",
  gap: vars.space.xs,
});

export const fieldLabel = style({
  fontSize: vars.fontSize.xs,
  fontWeight: 600,
  color: vars.color.textMuted,
});

export const select = style({
  width: "100%",
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  color: vars.color.text,
  backgroundColor: vars.color.surface,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.sm,
});

export const filterInput = style({
  width: "100%",
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  color: vars.color.text,
  backgroundColor: vars.color.surface,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.sm,
});

export const secondaryButton = style({
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  fontWeight: 600,
  color: vars.color.text,
  backgroundColor: vars.color.surface,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.sm,
  cursor: "pointer",
  selectors: {
    "&:hover:not(:disabled)": {
      backgroundColor: vars.color.surfaceMuted,
    },
    "&:disabled": {
      opacity: 0.6,
      cursor: "not-allowed",
    },
  },
});

export const tableWrapper = style({
  overflowX: "auto",
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.borderRadius.sm,
});

export const detailPanel = style({
  marginTop: vars.space.md,
  paddingTop: vars.space.md,
  borderTop: `1px solid ${vars.color.border}`,
  display: "flex",
  flexDirection: "column",
  gap: vars.space.md,
});

export const sectionHeader = style({
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: vars.space.sm,
  flexWrap: "wrap",
});

export const subTitle = style({
  margin: 0,
  fontSize: vars.fontSize.base,
  fontWeight: 600,
  color: vars.color.text,
});

export const dangerButton = style({
  padding: `${vars.space.xs} ${vars.space.sm}`,
  fontSize: vars.fontSize.xs,
  fontWeight: 600,
  color: "#ffffff",
  backgroundColor: vars.color.danger,
  border: "none",
  borderRadius: vars.borderRadius.sm,
  cursor: "pointer",
  selectors: {
    "&:hover:not(:disabled)": {
      opacity: 0.9,
    },
    "&:disabled": {
      opacity: 0.6,
      cursor: "not-allowed",
    },
  },
});

export const notice = style({
  padding: `${vars.space.sm} ${vars.space.md}`,
  fontSize: vars.fontSize.sm,
  color: "#166534",
  backgroundColor: "#dcfce7",
  border: "1px solid #bbf7d0",
  borderRadius: vars.borderRadius.sm,
});
