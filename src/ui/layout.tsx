import type { Child } from "hono/jsx";
import { classes, stylesheet } from "./generated/styles";

type LayoutProps = {
  /** 画面の題。`<title>` に「〈題〉 | Tenkyu」として入る */
  title: string;
  children?: Child;
};

/**
 * 画面の共通の枠。サーバー側で HTML を返し、JavaScript は使わない
 * （らくらくスマートフォン、LINE の中のブラウザ、AI エージェントでも通るように。ADR 0007、0017）。
 * スタイルは src/ui/styles/ の vanilla-extract から書き出した .css を `<style>` に入れる。
 */
export const Layout = ({ title, children }: LayoutProps) => (
  <html lang="ja">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex, nofollow" />
      <meta name="referrer" content="no-referrer" />
      <title>{`${title} | Tenkyu`}</title>
      <style dangerouslySetInnerHTML={{ __html: stylesheet }} />
    </head>
    <body>
      <header class={classes.header}>
        <p class={classes.brand}>Tenkyu</p>
      </header>
      <main class={classes.main}>{children}</main>
    </body>
  </html>
);

/** 枠に入れた画面を、`<!DOCTYPE html>` 付きの HTML の文字列にする。 */
export const renderPage = async (page: Child): Promise<string> =>
  `<!DOCTYPE html>${await page?.toString()}`;
