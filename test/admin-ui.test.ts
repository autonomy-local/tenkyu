import { env, SELF } from "cloudflare:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { ACCESS_JWT_HEADER, accessAuth } from "../src/admin/access";
import { adminHostOnly } from "../src/admin/host";
import { serveAdminUi } from "../src/admin/ui";
import { app as worker } from "../src/index";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "aud-tag-1";
const ADMIN_HOST = "admin.tenkyu.example";
const NOW = 1_700_000_000;
const UI_HTML = "<!doctype html><title>Tenkyu 管理画面</title>";

// ビルドした admin-ui/dist の代わり。引かれた道を覚え、どの道にも index.html を返す（SPA の扱い）
const fakeAssets = () => {
  const paths: string[] = [];
  const fetcher = {
    fetch: async (input: RequestInfo | URL) => {
      const req = input instanceof Request ? input : new Request(input);
      paths.push(new URL(req.url).pathname);
      return new Response(UI_HTML, {
        headers: { "Content-Type": "text/html" },
      });
    },
  } as unknown as Fetcher;
  return { fetcher, paths };
};

let token: string;
let foreignToken: string;
let probe: Hono;

beforeAll(async () => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const other = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "access-1" };
  const sign = (key: CryptoKey) =>
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "access-1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setSubject("operator-1")
      .setIssuedAt(NOW)
      .setExpirationTime(NOW + 600)
      .sign(key);
  token = await sign(keys.privateKey);
  foreignToken = await sign(other.privateKey);

  // 本番（src/index.ts）と同じ並びで、公開鍵だけを手元のものに差し替える
  probe = new Hono();
  probe.use(
    "/admin/*",
    adminHostOnly(),
    accessAuth({
      teamDomain: TEAM,
      aud: AUD,
      getKey: createLocalJWKSet({ keys: [jwk] }),
      now: () => NOW * 1000,
    }),
  );
  probe.use("/admin/*", serveAdminUi());
});

const get = (url: string, jwt: string | undefined, assets: Fetcher) =>
  probe.request(url, jwt ? { headers: { [ACCESS_JWT_HEADER]: jwt } } : {}, {
    ADMIN_HOST,
    ASSETS: assets,
  });

describe("管理画面（serveAdminUi）", () => {
  it("管理用のホスト名で正しい JWT があれば、/admin/* に管理画面が返る", async () => {
    const assets = fakeAssets();
    for (const path of ["/admin", "/admin/", "/admin/principals/p-1"]) {
      const res = await get(
        `https://${ADMIN_HOST}${path}`,
        token,
        assets.fetcher,
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(UI_HTML);
    }
    // ASSETS は /admin を外した道で引く
    expect(assets.paths).toEqual(["/", "/", "/principals/p-1"]);
  });

  it.each([
    ["利用者向けのホスト名", "https://engawa.example/admin/"],
    [
      "管理用のホスト名を含む別の名前",
      `https://${ADMIN_HOST}.evil.example/admin/`,
    ],
    ["Service Binding の内向きの名前", "https://tenkyu.internal/admin/"],
  ])(
    "%sからは、正しい JWT があっても管理画面が返らない（404）",
    async (_label, url) => {
      const assets = fakeAssets();
      const res = await get(url, token, assets.fetcher);
      expect(res.status).toBe(404);
      expect(assets.paths).toEqual([]);
    },
  );

  it("Access の JWT がない要求は、管理用のホスト名でも 401 で管理画面が返らない", async () => {
    const assets = fakeAssets();
    const res = await get(
      `https://${ADMIN_HOST}/admin/`,
      undefined,
      assets.fetcher,
    );
    expect(res.status).toBe(401);
    expect(assets.paths).toEqual([]);
  });

  it("検証できない JWT の要求は 403 で管理画面が返らない", async () => {
    const assets = fakeAssets();
    const res = await get(
      `https://${ADMIN_HOST}/admin/`,
      foreignToken,
      assets.fetcher,
    );
    expect(res.status).toBe(403);
    expect(assets.paths).toEqual([]);
  });

  it("/admin/api/* と GET 以外は管理画面にせず、次に回す", async () => {
    const assets = fakeAssets();
    const api = await get(
      `https://${ADMIN_HOST}/admin/api/principals`,
      token,
      assets.fetcher,
    );
    expect(api.status).toBe(404);
    const post = await probe.request(
      `https://${ADMIN_HOST}/admin/`,
      { method: "POST", headers: { [ACCESS_JWT_HEADER]: token } },
      { ADMIN_HOST, ASSETS: assets.fetcher },
    );
    expect(post.status).toBe(404);
    expect(assets.paths).toEqual([]);
  });
});

describe("Tenkyu の Worker の管理画面", () => {
  const vars = {
    ADMIN_HOST,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
  };

  it("利用者向けのホスト名で /admin/* を呼ぶと、JWT があっても 404", async () => {
    const assets = fakeAssets();
    const res = await worker.request(
      "https://engawa.example/admin/",
      { headers: { [ACCESS_JWT_HEADER]: token } },
      { ...vars, ASSETS: assets.fetcher },
    );
    expect(res.status).toBe(404);
    expect(assets.paths).toEqual([]);
  });

  it("管理用のホスト名でも、Access の JWT がなければ 401", async () => {
    const assets = fakeAssets();
    const res = await worker.request(
      `https://${ADMIN_HOST}/admin/`,
      {},
      { ...vars, ASSETS: assets.fetcher },
    );
    expect(res.status).toBe(401);
    expect(assets.paths).toEqual([]);
  });

  it("Access の設定（ACCESS_TEAM_DOMAIN、ACCESS_AUD）がなければ、JWT があっても 403", async () => {
    const assets = fakeAssets();
    const res = await worker.request(
      `https://${ADMIN_HOST}/admin/`,
      { headers: { [ACCESS_JWT_HEADER]: token } },
      { ADMIN_HOST, ASSETS: assets.fetcher },
    );
    expect(res.status).toBe(403);
    expect(assets.paths).toEqual([]);
  });

  it("Worker の入口からも、仮のサービスの Service Binding からも、管理画面は返らない", async () => {
    expect((await SELF.fetch("https://engawa.example/admin/")).status).toBe(
      404,
    );
    expect((await SELF.fetch("https://engawa.example/index.html")).status).toBe(
      404,
    );
    const res = await env.SERVICE.fetch(
      "https://service.example/tenkyu/admin/",
    );
    expect(res.status).toBe(404);
  });
});
