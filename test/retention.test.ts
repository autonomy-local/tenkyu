import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import {
  DEFAULT_RETENTION,
  deletePrincipal,
  purgeExpired,
  retentionFromEnv,
} from "../src/retention";
import wranglerToml from "../wrangler.toml?raw";

const DAY = 86_400;
const NOW = 1_800_000_000;

const ids = async (table: string): Promise<string[]> =>
  (
    await env.DB.prepare(`SELECT id FROM ${table} ORDER BY id`).all<{
      id: string;
    }>()
  ).results.map((r) => r.id);

const event = (id: string, createdAt: number) =>
  env.DB.prepare(
    "INSERT INTO auth_events (id, event_type, service, result, created_at) VALUES (?, 'login', 'engawa', 'success', ?)",
  ).bind(id, createdAt);

const code = (id: string, expiresAt: number, consumedAt: number | null) =>
  env.DB.prepare(
    "INSERT INTO email_codes (id, destination_hash, code_hash, expires_at, consumed_at, created_at) VALUES (?, 'd', 'c', ?, ?, ?)",
  ).bind(id, expiresAt, consumedAt, expiresAt - 600);

const pendingLogin = (
  id: string,
  expiresAt: number,
  consumedAt: number | null,
  destinationHash = "d",
) =>
  env.DB.prepare(
    "INSERT INTO pending_logins (id, destination_hash, return_to, expires_at, consumed_at, created_at) VALUES (?, ?, '/', ?, ?, ?)",
  ).bind(id, destinationHash, expiresAt, consumedAt, expiresAt - 600);

const session = (id: string, expiresAt: number, revokedAt: number | null) =>
  env.DB.prepare(
    "INSERT INTO sessions (id, sub, service, amr, auth_time, created_at, last_active_at, expires_at, revoked_at) VALUES (?, 'p-1', 'engawa', 'email_code', 1, 1, 1, ?, ?)",
  ).bind(id, expiresAt, revokedAt);

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_events"),
    env.DB.prepare("DELETE FROM email_codes"),
    env.DB.prepare("DELETE FROM pending_logins"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM identities"),
    env.DB.prepare("DELETE FROM principal_profiles"),
  ]);
});

describe("purgeExpired", () => {
  it("auth_events：記録から1年を過ぎた行が消え、期限内の行が残る", async () => {
    await env.DB.batch([
      event("old", NOW - 365 * DAY - 1),
      event("edge", NOW - 365 * DAY),
      event("new", NOW - DAY),
    ]);
    const result = await purgeExpired(env.DB, NOW);
    expect(result.authEvents).toBe(1);
    expect(await ids("auth_events")).toEqual(["edge", "new"]);
  });

  it("email_codes：期限切れか使ってから1日を過ぎた行が消え、ほかは残る", async () => {
    await env.DB.batch([
      code("expired-old", NOW - DAY - 1, null),
      code("consumed-old", NOW + 600, NOW - DAY - 1),
      code("expired-recent", NOW - 60, null),
      code("consumed-recent", NOW + 600, NOW - 60),
      code("live", NOW + 600, null),
    ]);
    const result = await purgeExpired(env.DB, NOW);
    expect(result.emailCodes).toBe(2);
    expect(await ids("email_codes")).toEqual([
      "consumed-recent",
      "expired-recent",
      "live",
    ]);
  });

  it("pending_logins：期限切れか使ってから1日を過ぎた行が消え、ほかは残る", async () => {
    await env.DB.batch([
      pendingLogin("expired-old", NOW - DAY - 1, null),
      pendingLogin("consumed-old", NOW + 600, NOW - DAY - 1),
      pendingLogin("expired-recent", NOW - 60, null),
      pendingLogin("consumed-recent", NOW + 600, NOW - 60),
      pendingLogin("live", NOW + 600, null),
    ]);
    const result = await purgeExpired(env.DB, NOW);
    expect(result.pendingLogins).toBe(2);
    expect(await ids("pending_logins")).toEqual([
      "consumed-recent",
      "expired-recent",
      "live",
    ]);
  });

  it("sessions：切れたか失効してから30日を過ぎた行が消え、ほかは残る", async () => {
    await env.DB.batch([
      session("expired-old", NOW - 30 * DAY - 1, null),
      session("revoked-old", NOW + DAY, NOW - 30 * DAY - 1),
      session("expired-recent", NOW - DAY, null),
      session("revoked-recent", NOW + DAY, NOW - DAY),
      session("live", NOW + DAY, null),
    ]);
    const result = await purgeExpired(env.DB, NOW);
    expect(result.sessions).toBe(2);
    expect(await ids("sessions")).toEqual([
      "expired-recent",
      "live",
      "revoked-recent",
    ]);
  });

  it("期限は設定の値で変えられる", async () => {
    await env.DB.batch([event("a", NOW - 8 * DAY), event("b", NOW - 6 * DAY)]);
    await purgeExpired(env.DB, NOW, {
      ...DEFAULT_RETENTION,
      authEventsDays: 7,
    });
    expect(await ids("auth_events")).toEqual(["b"]);
  });
});

describe("retentionFromEnv", () => {
  it("設定がなければ docs/data-retention.md の〔案〕の値", () => {
    expect(retentionFromEnv({})).toEqual({
      authEventsDays: 365,
      emailCodesDays: 1,
      sessionsDays: 30,
      pendingLoginsDays: 1,
    });
  });

  it("設定の値を読む", () => {
    expect(
      retentionFromEnv({
        RETENTION_AUTH_EVENTS_DAYS: "90",
        RETENTION_EMAIL_CODES_DAYS: "2",
        RETENTION_SESSIONS_DAYS: "7",
        RETENTION_PENDING_LOGINS_DAYS: "3",
      }),
    ).toEqual({
      authEventsDays: 90,
      emailCodesDays: 2,
      sessionsDays: 7,
      pendingLoginsDays: 3,
    });
  });

  it.each(["0", "-1", "1.5", "abc"])(
    "%s のような値は例外で止める（消しすぎないように）",
    (value) => {
      expect(() =>
        retentionFromEnv({ RETENTION_SESSIONS_DAYS: value }),
      ).toThrow(/RETENTION_SESSIONS_DAYS/);
    },
  );
});

describe("Cron Trigger", () => {
  it("wrangler.toml に Cron の設定がある", () => {
    expect(wranglerToml).toMatch(/^\[triggers\]\ncrons = \["[^"]+"\]$/m);
  });

  it("scheduled から期限を過ぎた行を消す", async () => {
    await env.DB.batch([
      event("old", NOW - 400 * DAY),
      event("new", NOW - DAY),
    ]);
    const controller = createScheduledController({
      scheduledTime: NOW * 1000,
      cron: "30 18 * * *",
    });
    const ctx = createExecutionContext();
    await worker.scheduled(controller, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await ids("auth_events")).toEqual(["new"]);
  });
});

describe("deletePrincipal", () => {
  it("退会する主体の identities・sessions・email_codes・pending_logins・principal_profiles を物理削除し、auth_events の sub を NULL にする", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-1', 'p-1', 'email_code', 'mail-hash-1', ?)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-2', 'p-1', 'firebase', 'fb-uid-1', ?)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-other', 'p-2', 'email_code', 'mail-hash-2', ?)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO email_codes (id, destination_hash, code_hash, expires_at, created_at) VALUES ('ec-1', 'mail-hash-1', 'c', ?, ?)",
      ).bind(NOW + 600, NOW),
      env.DB.prepare(
        "INSERT INTO email_codes (id, destination_hash, code_hash, expires_at, created_at) VALUES ('ec-other', 'mail-hash-2', 'c', ?, ?)",
      ).bind(NOW + 600, NOW),
      pendingLogin("pl-1", NOW + 600, null, "mail-hash-1"),
      pendingLogin("pl-other", NOW + 600, null, "mail-hash-2"),
      session("s-1", NOW + DAY, null),
      env.DB.prepare(
        "INSERT INTO sessions (id, sub, service, amr, auth_time, created_at, last_active_at, expires_at) VALUES ('s-other', 'p-2', 'engawa', 'email_code', 1, 1, 1, ?)",
      ).bind(NOW + DAY),
      env.DB.prepare(
        "INSERT INTO auth_events (id, event_type, sub, service, result, created_at) VALUES ('ev-1', 'login', 'p-1', 'engawa', 'success', ?)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO auth_events (id, event_type, sub, service, result, created_at) VALUES ('ev-other', 'login', 'p-2', 'engawa', 'success', ?)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO principal_profiles (sub, name, updated_at) VALUES ('p-1', '山田太郎', ?)",
      ).bind(NOW),
      env.DB.prepare(
        "INSERT INTO principal_profiles (sub, name, updated_at) VALUES ('p-2', '佐藤花子', ?)",
      ).bind(NOW),
    ]);

    const result = await deletePrincipal(env.DB, "p-1");
    expect(result).toEqual({
      identities: 2,
      sessions: 1,
      emailCodes: 1,
      pendingLogins: 1,
      authEvents: 1,
      principalProfiles: 1,
    });

    expect(await ids("identities")).toEqual(["id-other"]);
    expect(await ids("email_codes")).toEqual(["ec-other"]);
    expect(await ids("pending_logins")).toEqual(["pl-other"]);
    expect(await ids("sessions")).toEqual(["s-other"]);

    const profiles = await env.DB.prepare(
      "SELECT sub, name FROM principal_profiles ORDER BY sub",
    ).all<{ sub: string; name: string }>();
    expect(profiles.results).toEqual([{ sub: "p-2", name: "佐藤花子" }]);

    const events = await env.DB.prepare(
      "SELECT id, sub FROM auth_events ORDER BY id",
    ).all<{ id: string; sub: string | null }>();
    expect(events.results).toEqual([
      { id: "ev-1", sub: null },
      { id: "ev-other", sub: "p-2" },
    ]);
  });
});
