import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { disable, findPrincipalId } from "../src/identities/index";
import { MemoryMailSender } from "../src/mail/memory";
import type { MailSender } from "../src/mail/types";
import type { PrincipalLedger } from "../src/principals/types";
import { hashDestination, issueCode } from "../src/verifiers/email-code/issue";
import {
  EMAIL_CODE_PROVIDER,
  verifyAndResolvePrincipal,
} from "../src/verifiers/email-code/principal";
import { FakePrincipalLedger } from "./fakes/principals";

const KEY = "test-hash-key";
const EMAIL = "Someone@Example.org";
const CODE = "042195";
const SERVICE = "engawa";
let now = 1_700_000_000;
let ledger: FakePrincipalLedger;

const issue = async (
  code = CODE,
  mail: MailSender = new MemoryMailSender(),
) => {
  const result = await issueCode(EMAIL, {
    db: env.DB,
    mail,
    hashKey: KEY,
    now: () => now,
    newCode: () => code,
    service: SERVICE,
  });
  if (!result.ok) throw new Error(`発行に失敗：${result.reason}`);
  return result;
};

const verify = (
  code = CODE,
  options: { ledger?: PrincipalLedger; email?: string } = {},
) =>
  verifyAndResolvePrincipal(options.email ?? EMAIL, code, {
    db: env.DB,
    hashKey: KEY,
    now: () => now,
    ledger: options.ledger ?? ledger,
    service: SERVICE,
  });

type EventRow = Record<string, unknown>;
const events = async (): Promise<EventRow[]> =>
  (
    await env.DB.prepare(
      "SELECT * FROM auth_events ORDER BY created_at, rowid",
    ).all<EventRow>()
  ).results;

const summary = (rows: EventRow[]) =>
  rows.map((r) => ({
    event_type: r.event_type,
    sub: r.sub,
    service: r.service,
    amr: r.amr,
    result: r.result,
  }));

/**
 * 記録にメールアドレスとコードが入っていないことを確かめる。
 * 列は決まったものだけで、乱数の id と時刻の created_at を除いた値に、入力の値が現れない
 */
const expectNoInputValues = (rows: EventRow[], codes: string[]) => {
  for (const row of rows)
    expect(Object.keys(row).sort()).toEqual([
      "actor_sub",
      "amr",
      "created_at",
      "document_type",
      "event_type",
      "id",
      "result",
      "service",
      "sub",
    ]);
  const dumped = JSON.stringify(
    rows.map(({ id: _id, created_at: _at, ...rest }) => rest),
  ).toLowerCase();
  expect(dumped).not.toContain(EMAIL.toLowerCase());
  expect(dumped).not.toContain("someone");
  for (const code of codes) expect(dumped).not.toContain(code);
};

beforeEach(async () => {
  now = 1_700_000_000;
  ledger = new FakePrincipalLedger(() => now);
  await env.DB.prepare("DELETE FROM email_codes").run();
  await env.DB.prepare("DELETE FROM identities").run();
  await env.DB.prepare("DELETE FROM auth_events").run();
});

describe("verifyAndResolvePrincipal", () => {
  it("発行して正しいコードで検証すると、主体を作ってひもづけ、その ID を返す", async () => {
    await issue();
    now += 60;
    const result = await verify();
    expect(result).toMatchObject({ ok: true, created: true });
    if (!result.ok) throw new Error("unreachable");

    expect(ledger.principals).toEqual([
      { principal_id: result.principalId, status: "active" },
    ]);
    // identities には、平文ではなくメールアドレスの鍵つきハッシュでひもづく
    expect(
      await findPrincipalId(
        env.DB,
        EMAIL_CODE_PROVIDER,
        await hashDestination(EMAIL, KEY),
      ),
    ).toBe(result.principalId);
  });

  it("2回目のログインでは、同じ主体の ID を返し、主体を作らない", async () => {
    await issue();
    const first = await verify();
    if (!first.ok) throw new Error(`1回目に失敗：${first.reason}`);

    now += 120;
    await issue("314159");
    const second = await verify("314159", { email: " someone@example.ORG " });
    expect(second).toEqual({
      ok: true,
      principalId: first.principalId,
      created: false,
    });
    expect(ledger.principals).toHaveLength(1);
  });

  it("コードが違えば主体を引かず、作らない", async () => {
    await issue();
    expect(await verify("000000")).toEqual({ ok: false, reason: "mismatch" });
    expect(ledger.principals).toHaveLength(0);
  });

  it("メールアドレスの行が無効化されていれば失敗し、主体を作り直さない", async () => {
    await issue();
    const first = await verify();
    if (!first.ok) throw new Error(`1回目に失敗：${first.reason}`);
    const row = await env.DB.prepare("SELECT id FROM identities WHERE sub = ?")
      .bind(first.principalId)
      .first<{ id: string }>();
    if (!row) throw new Error("行がない");
    await disable(env.DB, row.id);

    now += 120;
    await issue("314159");
    expect(await verify("314159")).toEqual({
      ok: false,
      reason: "identity_disabled",
    });
    expect(ledger.principals).toHaveLength(1);
  });

  it("台帳で主体を作れなければ失敗し、ひもづけない", async () => {
    const failing: PrincipalLedger = {
      createPrincipal: async () => ({
        ok: false,
        error: { error_code: "internal_error" },
      }),
      getPrincipal: ledger.getPrincipal.bind(ledger),
      getSessionPolicy: ledger.getSessionPolicy.bind(ledger),
    };
    await issue();
    expect(await verify(CODE, { ledger: failing })).toEqual({
      ok: false,
      reason: "ledger_error",
    });
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM identities",
    ).first<{ n: number }>();
    expect(count?.n).toBe(0);
  });
});

describe("auth_events への記録", () => {
  it("発行・送信・検証の各段階が入り、メールアドレスとコードは入らない", async () => {
    await issue();
    now += 60;
    await verify("000000");
    now += 60;
    const result = await verify();
    if (!result.ok) throw new Error(`検証に失敗：${result.reason}`);

    const rows = await events();
    const base = { sub: null, service: SERVICE, amr: "email_code" };
    expect(summary(rows)).toEqual([
      { ...base, event_type: "code_issue", result: "success" },
      { ...base, event_type: "code_send", result: "success" },
      { ...base, event_type: "code_verify", result: "failure" },
      { ...base, event_type: "code_verify", result: "success" },
    ]);
    expectNoInputValues(rows, [CODE, "000000"]);
  });

  it("頻度の制限で断った発行と、送れなかった送信は failure で入り、メールアドレスとコードは入らない", async () => {
    const failingMail: MailSender = {
      send: async () => ({ status: "failed" }),
    };
    const sendFailed = await issueCode(EMAIL, {
      db: env.DB,
      mail: failingMail,
      hashKey: KEY,
      now: () => now,
      newCode: () => CODE,
      service: SERVICE,
    });
    expect(sendFailed).toEqual({ ok: false, reason: "send_failed" });
    const limited = await issueCode(EMAIL, {
      db: env.DB,
      mail: new MemoryMailSender(),
      hashKey: KEY,
      now: () => now,
      newCode: () => "271828",
      service: SERVICE,
    });
    expect(limited).toEqual({ ok: false, reason: "rate_limited" });

    const rows = await events();
    const base = { sub: null, service: SERVICE, amr: "email_code" };
    expect(summary(rows)).toEqual([
      { ...base, event_type: "code_issue", result: "success" },
      { ...base, event_type: "code_send", result: "failure" },
      { ...base, event_type: "code_issue", result: "failure" },
    ]);
    expectNoInputValues(rows, [CODE, "271828"]);
  });

  it("サービスを指定しない発行は、記録を残さない（これまでの呼び出し方のまま）", async () => {
    await issueCode(EMAIL, {
      db: env.DB,
      mail: new MemoryMailSender(),
      hashKey: KEY,
      now: () => now,
    });
    expect(await events()).toEqual([]);
  });
});
