// 生成物。src/ui/styles/*.css.ts から `pnpm run build:ui` で作る。手で直さない

export const stylesheet =
  ':root{--hmanri0:#f7f7f5;--hmanri1:#fff;--hmanri2:#1f2328;--hmanri3:#57606a;--hmanri4:#0b5cad;--hmanri5:#fff;--hmanri6:#c9ced4;--hmanri7:#f2a900;--hmanri8:4px;--hmanri9:8px;--hmanria:16px;--hmanrib:24px;--hmanric:32px;--hmanrid:.9375rem;--hmanrie:1.0625rem;--hmanrif:1.375rem;--hmanrig:system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif;--hmanrih:8px}*,:before,:after{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{font-family:var(--hmanrig);font-size:var(--hmanrie);background-color:var(--hmanri0);color:var(--hmanri2);margin:0;line-height:1.7}._41envz0{background-color:var(--hmanri1);border-bottom:1px solid var(--hmanri6);padding:var(--hmanri9) var(--hmanria)}._41envz1{font-size:var(--hmanrie);margin:0;font-weight:700}._41envz2{max-width:480px;padding:var(--hmanrib) var(--hmanria);margin:0 auto}._41envz3{margin:0 0 var(--hmanria);font-size:var(--hmanrif);line-height:1.4}._41envz4{margin:0 0 var(--hmanrib);color:var(--hmanri3)}._41envz5{margin-bottom:var(--hmanrib);display:block}._41envz6{margin-bottom:var(--hmanri8);font-weight:700;display:block}._41envz7{width:100%;min-height:48px;padding:var(--hmanri9) var(--hmanria);font-size:var(--hmanrie);color:var(--hmanri2);background-color:var(--hmanri1);border:2px solid var(--hmanri6);border-radius:var(--hmanrih);font-family:inherit;display:block}._41envz7:focus{outline:3px solid var(--hmanri7);outline-offset:1px;border-color:var(--hmanri4)}._41envz8{width:100%;min-height:48px;padding:var(--hmanri9) var(--hmanria);font-size:var(--hmanrie);color:var(--hmanri5);background-color:var(--hmanri4);border-radius:var(--hmanrih);cursor:pointer;border:none;font-family:inherit;font-weight:700;display:block}._41envz8:focus{outline:3px solid var(--hmanri7);outline-offset:2px}._41envz8:disabled{opacity:.65;cursor:wait}._41envz9{margin-bottom:var(--hmanrib)}._41envza{align-items:center;gap:var(--hmanri9);margin-top:var(--hmanrib);color:var(--hmanri3);font-size:var(--hmanrid);display:flex}._41envza:before,._41envza:after{content:"";background-color:var(--hmanri6);flex:1;height:1px}._41envzb{margin:var(--hmanria) 0 0;color:var(--hmanri2);font-size:var(--hmanrid)}';

export const classes = {
  alert: "_41envzb",
  brand: "_41envz1",
  button: "_41envz8",
  divider: "_41envza",
  field: "_41envz5",
  header: "_41envz0",
  heading: "_41envz3",
  input: "_41envz7",
  label: "_41envz6",
  lead: "_41envz4",
  main: "_41envz2",
  passkeySection: "_41envz9",
} as const;
