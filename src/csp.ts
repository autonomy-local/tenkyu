import { stylesheet } from "./ui/generated/styles";

const BASE_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
] as const;

/** 管理画面（admin-ui）の HTML 応答に付ける Content-Security-Policy */
export const ADMIN_CSP = [
  BASE_CSP_DIRECTIVES[0],
  BASE_CSP_DIRECTIVES[1],
  "style-src 'self'",
  ...BASE_CSP_DIRECTIVES.slice(2),
].join("; ");

let authCspPromise: Promise<string> | undefined;

const computeSha256Base64 = async (input: string): Promise<string> => {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
};

/**
 * ログイン・認証画面（src/ui/）の HTML 応答に付ける Content-Security-Policy を返す。
 * 共通レイアウトの `<style>` に埋め込む静的スタイルシートの SHA-256 ハッシュだけを許可し、
 * `'unsafe-inline'` を避ける。
 */
export const getAuthCsp = (): Promise<string> => {
  if (!authCspPromise) {
    authCspPromise = computeSha256Base64(stylesheet).then((hash) =>
      [
        BASE_CSP_DIRECTIVES[0],
        BASE_CSP_DIRECTIVES[1],
        `style-src 'self' 'sha256-${hash}'`,
        ...BASE_CSP_DIRECTIVES.slice(2),
      ].join("; "),
    );
  }
  return authCspPromise;
};
