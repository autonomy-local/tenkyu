import type { MiddlewareHandler } from "hono";
import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { ADMIN_CSP } from "../csp";
import { type AccessVariables, accessAuth } from "./access";

/** 管理画面の道の頭。admin-ui/ は Vite の base をこれに合わせてビルドする（admin-ui/vite.config.ts） */
export const ADMIN_UI_BASE = "/admin";

/**
 * Access の検証に使う設定（Workers の vars）。配備先ごとの値なので wrangler.toml には書かず、配備の設定（Pulumi、今-20a）で入れる。
 * ASSETS は wrangler.toml の [assets] の結び付け（ビルドした admin-ui/dist）。
 */
export type AdminUiBindings = {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ASSETS?: Fetcher;
};

// 公開鍵の取得はチームのドメインごとに使い回す（要求のたびに取りに行かない）
const remoteKeys = new Map<string, JWTVerifyGetKey>();
const keysFor = (teamDomain: string): JWTVerifyGetKey => {
  let getKey = remoteKeys.get(teamDomain);
  if (!getKey) {
    getKey = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    remoteKeys.set(teamDomain, getKey);
  }
  return getKey;
};

/**
 * Workers の vars（ACCESS_TEAM_DOMAIN、ACCESS_AUD）から設定を読んで accessAuth を掛けるミドルウェア。
 * どちらかがないときは、どの要求も 403 にする（安全側に倒す）。
 */
export const accessAuthFromEnv =
  (): MiddlewareHandler<{
    Bindings: AdminUiBindings;
    Variables: AccessVariables;
  }> =>
  async (c, next) => {
    const teamDomain = c.env?.ACCESS_TEAM_DOMAIN?.trim().replace(/\/+$/, "");
    const aud = c.env?.ACCESS_AUD?.trim();
    if (!teamDomain || !aud) return c.text("Forbidden", 403);
    // accessAuth は Bindings を問わないので、型だけを広げて渡す
    const verify: MiddlewareHandler = accessAuth({
      teamDomain,
      aud,
      getKey: keysFor(teamDomain),
    });
    return verify(c, next);
  };

const isAdminApi = (path: string) =>
  path === `${ADMIN_UI_BASE}/api` || path.startsWith(`${ADMIN_UI_BASE}/api/`);

/**
 * ビルドした管理画面（admin-ui/dist）を ASSETS から返すミドルウェア（次-3b）。
 * `/admin/*` の GET と HEAD だけを受け、`/admin` を外した道で ASSETS を引く。管理の口（`/admin/api/*`）と、ほかの要求は次に回す。
 * 管理用のホスト名（adminHostOnly）と Access の JWT（accessAuthFromEnv）は、これより前に付ける。
 */
export const serveAdminUi =
  (): MiddlewareHandler<{ Bindings: AdminUiBindings }> => async (c, next) => {
    const url = new URL(c.req.url);
    const path = url.pathname;
    const inUi = path === ADMIN_UI_BASE || path.startsWith(`${ADMIN_UI_BASE}/`);
    const method = c.req.method;
    if (!inUi || isAdminApi(path) || (method !== "GET" && method !== "HEAD")) {
      return next();
    }
    const assets = c.env?.ASSETS;
    if (!assets) return c.notFound();
    url.pathname = path.slice(ADMIN_UI_BASE.length) || "/";
    const res = await assets.fetch(new Request(url, c.req.raw));
    if (!res.headers.get("Content-Type")?.includes("text/html")) {
      return res;
    }
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", ADMIN_CSP);
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
