import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { selectPrincipalLedger } from "../src/principals/index";
import { MizuchoPrincipalLedger } from "../src/principals/mizucho";

const BASE = "https://ledger.internal";

const setMode = async (body: Record<string, unknown>) => {
  const response = await env.LEDGER.fetch(`${BASE}/__control`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
};

afterEach(async () => {
  await setMode({ mode: "reset" });
});

describe("MizuchoPrincipalLedger（仮の台帳との結合）", () => {
  it("仮の台帳を相手に、主体の作成・照会・上限と時間の取得が通る", async () => {
    const ledger = selectPrincipalLedger({
      PRINCIPALS_BACKEND: "mizucho",
      DB: env.DB,
      LEDGER: env.LEDGER,
    });

    const created = await ledger.createPrincipal();
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.status).toBe("active");
    expect(typeof created.value.created_at).toBe("number");
    const id = created.value.principal_id;

    const found = await ledger.getPrincipal(id);
    expect(found).toEqual({
      ok: true,
      value: { principal_id: id, status: "active" },
    });

    const policy = await ledger.getSessionPolicy(id, "engawa");
    expect(policy).toEqual({
      ok: true,
      value: { max_concurrent_sessions: 1, idle_timeout_seconds: 1800 },
    });
  });

  it("ない主体や形の違う ID・許可されないサービスは、約束の失敗の種類を返す", async () => {
    const ledger = new MizuchoPrincipalLedger(env.LEDGER);
    const created = await ledger.createPrincipal();
    if (!created.ok) throw new Error("作成に失敗した");

    expect(await ledger.getPrincipal(crypto.randomUUID())).toEqual({
      ok: false,
      error: { error_code: "principal_not_found" },
    });
    expect(await ledger.getPrincipal("not-a-uuid")).toEqual({
      ok: false,
      error: { error_code: "invalid_principal_id" },
    });
    expect(await ledger.getPrincipal("")).toEqual({
      ok: false,
      error: { error_code: "invalid_principal_id" },
    });
    expect(await ledger.getSessionPolicy("", "engawa")).toEqual({
      ok: false,
      error: { error_code: "invalid_principal_id" },
    });
    expect(
      await ledger.getSessionPolicy(created.value.principal_id, ""),
    ).toEqual({
      ok: false,
      error: { error_code: "service_not_allowed" },
    });
  });

  it("台帳が 503 を返すとき、決めた形のエラー（internal_error）を返す", async () => {
    const ledger = new MizuchoPrincipalLedger(env.LEDGER);
    const created = await ledger.createPrincipal();
    if (!created.ok) throw new Error("作成に失敗した");
    const id = created.value.principal_id;

    await setMode({ mode: "error" });

    expect(await ledger.createPrincipal()).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });
    expect(await ledger.getPrincipal(id)).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });
    expect(await ledger.getSessionPolicy(id, "engawa")).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });
  });

  it("台帳が時間内に応えないとき、タイムアウトして internal_error を返す", async () => {
    const ledger = new MizuchoPrincipalLedger(env.LEDGER, { timeoutMs: 50 });
    await setMode({ mode: "hang", delayMs: 1000 });

    const startedAt = Date.now();
    const result = await ledger.createPrincipal();
    const elapsedMs = Date.now() - startedAt;

    expect(result).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });
    expect(elapsedMs).toBeLessThan(500);
  });

  it("ヘッダー受信後に本文の読み取りが時間内に終わらないときも、タイムアウトして internal_error を返す", async () => {
    const stalledBodyFetcher = {
      fetch: (_input: RequestInfo | URL, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener(
                "abort",
                () => {
                  reject(
                    new DOMException(
                      "The operation was aborted.",
                      "AbortError",
                    ),
                  );
                },
                { once: true },
              );
            }),
        } as unknown as Response),
    } as unknown as Fetcher;

    const ledger = new MizuchoPrincipalLedger(stalledBodyFetcher, {
      timeoutMs: 50,
    });
    const startedAt = Date.now();
    const result = await ledger.createPrincipal();
    const elapsedMs = Date.now() - startedAt;

    expect(result).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });
    expect(elapsedMs).toBeLessThan(500);
  });

  it("通信が例外で落ちたとき・JSON が壊れているときも internal_error を返す", async () => {
    const failingFetcher = {
      fetch: () => Promise.reject(new Error("connection reset")),
    } as unknown as Fetcher;
    const failingLedger = new MizuchoPrincipalLedger(failingFetcher);
    expect(await failingLedger.createPrincipal()).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });

    const brokenJsonFetcher = {
      fetch: () =>
        Promise.resolve(
          new Response("not-json", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
    } as unknown as Fetcher;
    const brokenLedger = new MizuchoPrincipalLedger(brokenJsonFetcher);
    expect(await brokenLedger.getPrincipal("p-1")).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });

    const invalidShapeFetcher = {
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ wrong: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
    } as unknown as Fetcher;
    const invalidShapeLedger = new MizuchoPrincipalLedger(invalidShapeFetcher);
    expect(await invalidShapeLedger.getSessionPolicy("p-1", "engawa")).toEqual({
      ok: false,
      error: { error_code: "internal_error" },
    });
  });
});
