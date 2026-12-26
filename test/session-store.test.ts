import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { CONTRACT_VERSION } from "../src/contract";
import { SessionStore } from "../src/sessions/store";
import {
  generateSessionId,
  hashSessionId,
  legacyHashSessionId,
} from "../src/sessions/token";
import { FakePrincipalLedger } from "./fakes/principals";

let now = 1_700_000_000;
const store = () => new SessionStore(env.DB, { now: () => now });

const input = {
  sub: "p-1",
  service: "engawa",
  amr: "email_code",
  authTime: 1_700_000_000,
  ttlSeconds: 3600,
} as const;

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.prepare("DELETE FROM sessions").run();
});

describe("SessionStore", () => {
  it("作成→検証→ログアウト→検証の失敗", async () => {
    const created = await store().create(input);
    expect(created.expiresAt).toBe(now + 3600);

    expect(await store().verify(created.token, "engawa")).toEqual({
      valid: true,
      sub: "p-1",
      service: "engawa",
      amr: "email_code",
      assurance: "email",
      auth_time: 1_700_000_000,
      expires_at: now + 3600,
      version: CONTRACT_VERSION,
    });

    expect(await store().logout(created.token, "engawa")).toEqual({
      revoked: true,
      version: CONTRACT_VERSION,
    });
    expect(await store().verify(created.token, "engawa")).toEqual({
      valid: false,
      reason: "revoked",
      version: CONTRACT_VERSION,
    });
    // 2度目のログアウトは失効させるものがない
    expect((await store().logout(created.token, "engawa")).revoked).toBe(false);
  });

  it("期限を過ぎたセッションは expired", async () => {
    const created = await store().create(input);
    now += 3600;
    expect(await store().verify(created.token, "engawa")).toEqual({
      valid: false,
      reason: "expired",
      version: CONTRACT_VERSION,
    });
  });

  it("失効させたセッションは revoked", async () => {
    const created = await store().create(input);
    expect(await store().revoke(created.id)).toBe(true);
    expect(await store().verify(created.token, "engawa")).toMatchObject({
      valid: false,
      reason: "revoked",
    });
    expect(await store().revoke(created.id)).toBe(false);
  });

  it("知らないトークン、空のトークン、別のサービスは unknown", async () => {
    const created = await store().create(input);
    for (const [token, service] of [
      ["no-such-token", "engawa"],
      ["", "engawa"],
      [created.token, "bunko"],
    ]) {
      expect(await store().verify(token, service)).toEqual({
        valid: false,
        reason: "unknown",
        version: CONTRACT_VERSION,
      });
    }
    // 別のサービスからはログアウトさせられない
    expect((await store().logout(created.token, "bunko")).revoked).toBe(false);
  });

  it("sessions にトークンを平文で入れない", async () => {
    const created = await store().create(input);
    const rows = (
      await env.DB.prepare("SELECT * FROM sessions").all<
        Record<string, unknown>
      >()
    ).results;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(await hashSessionId(created.token));
    expect(created.id).toBe(rows[0].id);
    for (const value of Object.values(rows[0])) {
      expect(String(value)).not.toContain(created.token);
    }
  });

  it("SHA-384 に替える前（SHA-256）に作ったセッションも、期限まで検証とログアウトができる（#330）", async () => {
    const token = generateSessionId();
    await env.DB.prepare(
      "INSERT INTO sessions (id, sub, service, amr, assurance, auth_time, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        await legacyHashSessionId(token),
        "p-1",
        "engawa",
        "email_code",
        "email",
        now,
        now,
        now,
        now + 3600,
      )
      .run();

    expect(await store().verify(token, "engawa")).toMatchObject({
      valid: true,
      sub: "p-1",
    });
    expect(await store().logout(token, "engawa")).toEqual({
      revoked: true,
      version: CONTRACT_VERSION,
    });
    expect(await store().verify(token, "engawa")).toMatchObject({
      valid: false,
      reason: "revoked",
    });
  });

  it("新しく作るセッションの ID は SHA-384 のハッシュ（96文字）で、SHA-256 の行は作らない（#330）", async () => {
    const created = await store().create(input);
    expect(created.id).toMatch(/^[0-9a-f]{96}$/);
    const legacy = await env.DB.prepare("SELECT id FROM sessions WHERE id = ?")
      .bind(await legacyHashSessionId(created.token))
      .first();
    expect(legacy).toBeNull();
  });
});

describe("SessionStore の同時セッション上限（今-12a）", () => {
  const createPrincipal = async (ledger: FakePrincipalLedger) => {
    const res = await ledger.createPrincipal();
    if (!res.ok) throw new Error("テスト用の主体を作れませんでした");
    return res.value.principal_id;
  };

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM auth_events").run();
  });

  it("上限1でログインを2回すると、1回目のセッションの検証が limit_exceeded で失敗する", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    const limitedStore = new SessionStore(env.DB, { now: () => now, ledger });

    const first = await limitedStore.create({ ...input, sub });
    now += 10;
    const second = await limitedStore.create({ ...input, sub });

    expect(await limitedStore.verify(first.token, "engawa")).toEqual({
      valid: false,
      reason: "limit_exceeded",
      version: CONTRACT_VERSION,
    });
    expect(await limitedStore.verify(second.token, "engawa")).toMatchObject({
      valid: true,
      sub,
      service: "engawa",
    });
  });

  it("FakePrincipalLedger の policies から上限を受け取り、超えた分だけ古いセッションから失効させる", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    ledger.policies.set(`${sub}:engawa`, {
      max_concurrent_sessions: 2,
      idle_timeout_seconds: 1800,
    });
    const limitedStore = new SessionStore(env.DB, { now: () => now, ledger });

    const s1 = await limitedStore.create({ ...input, sub });
    now += 10;
    const s2 = await limitedStore.create({ ...input, sub });
    now += 10;
    const s3 = await limitedStore.create({ ...input, sub });

    expect(await limitedStore.verify(s1.token, "engawa")).toEqual({
      valid: false,
      reason: "limit_exceeded",
      version: CONTRACT_VERSION,
    });
    expect((await limitedStore.verify(s2.token, "engawa")).valid).toBe(true);
    expect((await limitedStore.verify(s3.token, "engawa")).valid).toBe(true);
  });

  it("別のサービスや期限切れのセッションは上限に数えない", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    const limitedStore = new SessionStore(env.DB, { now: () => now, ledger });

    const expiredEngawa = await limitedStore.create({
      ...input,
      sub,
      ttlSeconds: 30,
    });
    const bunko = await limitedStore.create({
      ...input,
      sub,
      service: "bunko",
    });

    now += 30;
    const newEngawa = await limitedStore.create({ ...input, sub });

    expect(await limitedStore.verify(expiredEngawa.token, "engawa")).toEqual({
      valid: false,
      reason: "expired",
      version: CONTRACT_VERSION,
    });
    expect((await limitedStore.verify(bunko.token, "bunko")).valid).toBe(true);
    expect((await limitedStore.verify(newEngawa.token, "engawa")).valid).toBe(
      true,
    );
  });

  it("上限が 0 または台帳がエラーを返したときは作成を失敗させ、login の失敗を残す", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    ledger.policies.set(`${sub}:engawa`, {
      max_concurrent_sessions: 0,
      idle_timeout_seconds: 1800,
    });
    const limitedStore = new SessionStore(env.DB, { now: () => now, ledger });

    await expect(limitedStore.create({ ...input, sub })).rejects.toThrow();
    await expect(
      limitedStore.create({ ...input, sub: "missing-principal" }),
    ).rejects.toThrow();

    const rows = (
      await env.DB.prepare(
        "SELECT event_type, sub, result FROM auth_events ORDER BY rowid",
      ).all<{ event_type: string; sub: string; result: string }>()
    ).results;
    expect(rows).toEqual([
      { event_type: "login", sub, result: "failure" },
      { event_type: "login", sub: "missing-principal", result: "failure" },
    ]);
  });
});

describe("SessionStore の記録（auth_events）", () => {
  type EventRow = {
    event_type: string;
    sub: string | null;
    service: string;
    amr: string | null;
    result: string;
    created_at: number;
  };
  const events = async (): Promise<EventRow[]> =>
    (
      await env.DB.prepare(
        "SELECT event_type, sub, service, amr, result, created_at FROM auth_events ORDER BY created_at, event_type",
      ).all<EventRow>()
    ).results;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM auth_events").run();
  });

  it("作成は login として残る", async () => {
    await store().create(input);
    expect(await events()).toEqual([
      {
        event_type: "login",
        sub: "p-1",
        service: "engawa",
        amr: "email_code",
        result: "success",
        created_at: 1_700_000_000,
      },
    ]);
  });

  it("ログアウトは logout として残る", async () => {
    const created = await store().create(input);
    now += 60;
    await store().logout(created.token, "engawa");
    expect((await events()).at(-1)).toEqual({
      event_type: "logout",
      sub: "p-1",
      service: "engawa",
      amr: "email_code",
      result: "success",
      created_at: 1_700_000_060,
    });
  });

  it("失効は session_revoke として残る", async () => {
    const created = await store().create(input);
    now += 120;
    await store().revoke(created.id);
    expect((await events()).at(-1)).toEqual({
      event_type: "session_revoke",
      sub: "p-1",
      service: "engawa",
      amr: "email_code",
      result: "success",
      created_at: 1_700_000_120,
    });
  });

  it("失効させるものがなかったログアウトと失効は残さない", async () => {
    const created = await store().create(input);
    await store().logout("no-such-token", "engawa");
    await store().logout(created.token, "bunko");
    await store().revoke("no-such-id");
    expect((await events()).map((e) => e.event_type)).toEqual(["login"]);

    await store().revoke(created.id);
    await store().revoke(created.id);
    await store().logout(created.token, "engawa");
    expect((await events()).map((e) => e.event_type)).toEqual([
      "login",
      "session_revoke",
    ]);
  });

  it("記録に平文のトークンを入れない", async () => {
    const created = await store().create(input);
    await store().logout(created.token, "engawa");
    const rows = (
      await env.DB.prepare("SELECT * FROM auth_events").all<
        Record<string, unknown>
      >()
    ).results;
    for (const row of rows) {
      for (const value of Object.values(row)) {
        expect(String(value)).not.toContain(created.token);
      }
    }
  });

  it("同時セッションの上限で切ったときは session_limit_exceeded として残る", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const createdPrincipal = await ledger.createPrincipal();
    if (!createdPrincipal.ok)
      throw new Error("テスト用の主体を作れませんでした");
    const sub = createdPrincipal.value.principal_id;
    const limitedStore = new SessionStore(env.DB, { now: () => now, ledger });

    await limitedStore.create({ ...input, sub });
    now += 60;
    await limitedStore.create({ ...input, sub });

    expect(await events()).toEqual([
      {
        event_type: "login",
        sub,
        service: "engawa",
        amr: "email_code",
        result: "success",
        created_at: 1_700_000_000,
      },
      {
        event_type: "login",
        sub,
        service: "engawa",
        amr: "email_code",
        result: "success",
        created_at: 1_700_000_060,
      },
      {
        event_type: "session_limit_exceeded",
        sub,
        service: "engawa",
        amr: "email_code",
        result: "success",
        created_at: 1_700_000_060,
      },
    ]);
  });
});

describe("SessionStore の無操作タイムアウト（今-12b）", () => {
  const createPrincipal = async (ledger: FakePrincipalLedger) => {
    const res = await ledger.createPrincipal();
    if (!res.ok) throw new Error("テスト用の主体を作れませんでした");
    return res.value.principal_id;
  };

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM auth_events").run();
  });

  it("無操作の時間を過ぎたセッションの検証が idle_timeout で失敗する", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    ledger.policies.set(`${sub}:engawa`, {
      max_concurrent_sessions: 1,
      idle_timeout_seconds: 1800,
    });
    const idleStore = new SessionStore(env.DB, { now: () => now, ledger });

    const created = await idleStore.create({
      ...input,
      sub,
      ttlSeconds: 7200,
    });
    now += 1800;

    expect(await idleStore.verify(created.token, "engawa")).toEqual({
      valid: false,
      reason: "idle_timeout",
      version: CONTRACT_VERSION,
    });
    // 失効済みのセッションを再度検証しても idle_timeout を返す
    expect(await idleStore.verify(created.token, "engawa")).toEqual({
      valid: false,
      reason: "idle_timeout",
      version: CONTRACT_VERSION,
    });
  });

  it("時間内に検証すると、最終の操作の時刻が進み、期限が延びる", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    ledger.policies.set(`${sub}:engawa`, {
      max_concurrent_sessions: 1,
      idle_timeout_seconds: 1800,
    });
    const idleStore = new SessionStore(env.DB, { now: () => now, ledger });

    const created = await idleStore.create({
      ...input,
      sub,
      ttlSeconds: 7200,
    });
    now += 1000;
    expect(await idleStore.verify(created.token, "engawa")).toMatchObject({
      valid: true,
      sub,
      service: "engawa",
    });

    const row = await env.DB.prepare(
      "SELECT last_active_at FROM sessions WHERE id = ?",
    )
      .bind(created.id)
      .first<{ last_active_at: number }>();
    expect(row?.last_active_at).toBe(1_700_001_000);

    // 作成から 2000 秒後でも、前回の操作から 1000 秒後なので有効のまま
    now += 1000;
    expect(await idleStore.verify(created.token, "engawa")).toMatchObject({
      valid: true,
      sub,
    });

    // その時点から 1800 秒経つと無操作で切れる
    now += 1800;
    expect(await idleStore.verify(created.token, "engawa")).toEqual({
      valid: false,
      reason: "idle_timeout",
      version: CONTRACT_VERSION,
    });
  });

  it("auth_events に無操作で切れた記録（session_timeout）が入り、重複しない", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    ledger.policies.set(`${sub}:engawa`, {
      max_concurrent_sessions: 1,
      idle_timeout_seconds: 600,
    });
    const idleStore = new SessionStore(env.DB, { now: () => now, ledger });

    const created = await idleStore.create({
      ...input,
      sub,
      ttlSeconds: 7200,
    });
    now += 600;
    await idleStore.verify(created.token, "engawa");
    now += 10;
    await idleStore.verify(created.token, "engawa");

    const rows = (
      await env.DB.prepare(
        "SELECT event_type, sub, service, amr, result, created_at FROM auth_events ORDER BY rowid",
      ).all<{
        event_type: string;
        sub: string;
        service: string;
        amr: string;
        result: string;
        created_at: number;
      }>()
    ).results;
    expect(rows).toEqual([
      {
        event_type: "login",
        sub,
        service: "engawa",
        amr: "email_code",
        result: "success",
        created_at: 1_700_000_000,
      },
      {
        event_type: "session_timeout",
        sub,
        service: "engawa",
        amr: "email_code",
        result: "success",
        created_at: 1_700_000_600,
      },
    ]);
  });

  it("台帳からポリシーを取れないときは安全側（unknown）で失敗する", async () => {
    const ledger = new FakePrincipalLedger(() => now);
    const sub = await createPrincipal(ledger);
    const idleStore = new SessionStore(env.DB, { now: () => now, ledger });

    const created = await idleStore.create({
      ...input,
      sub,
      ttlSeconds: 7200,
    });
    // 台帳から主体が消えた・エラーを返す状態を再現
    ledger.principals.length = 0;

    expect(await idleStore.verify(created.token, "engawa")).toEqual({
      valid: false,
      reason: "unknown",
      version: CONTRACT_VERSION,
    });
  });
});
