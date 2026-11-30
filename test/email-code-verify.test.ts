import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryMailSender } from "../src/mail/memory";
import { CODE_TTL_SECONDS, issueCode } from "../src/verifiers/email-code/issue";
import {
  MAX_ATTEMPTS,
  verifyEmailCode,
} from "../src/verifiers/email-code/verify";

const KEY = "test-hash-key";
const EMAIL = "Someone@Example.org";
const CODE = "042195";
let now = 1_700_000_000;

const options = () => ({ db: env.DB, hashKey: KEY, now: () => now });

const issue = async (code = CODE) => {
  const result = await issueCode(EMAIL, {
    ...options(),
    mail: new MemoryMailSender(),
    newCode: () => code,
  });
  if (!result.ok) throw new Error(`発行に失敗：${result.reason}`);
  return result;
};

const row = async (id: string) =>
  env.DB.prepare(
    "SELECT attempt_count, consumed_at FROM email_codes WHERE id = ?",
  )
    .bind(id)
    .first<{ attempt_count: number; consumed_at: number | null }>();

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.prepare("DELETE FROM email_codes").run();
});

describe("verifyEmailCode", () => {
  it("正しいコードで成功し、使用済みになる", async () => {
    const { id } = await issue();
    now += 60;
    expect(await verifyEmailCode(EMAIL, CODE, options())).toEqual({
      ok: true,
      id,
    });
    expect(await row(id)).toEqual({ attempt_count: 1, consumed_at: now });
  });

  it("宛先の大文字・小文字と、コードの前後の空白の違いは同じに扱う", async () => {
    const { id } = await issue();
    expect(
      await verifyEmailCode("someone@example.org", ` ${CODE} `, options()),
    ).toEqual({ ok: true, id });
  });

  it("違うコードでは失敗し、回数を数える", async () => {
    const { id } = await issue();
    expect(await verifyEmailCode(EMAIL, "000000", options())).toEqual({
      ok: false,
      reason: "mismatch",
    });
    expect(await row(id)).toEqual({ attempt_count: 1, consumed_at: null });
  });

  it("発行していない宛先では失敗する", async () => {
    expect(await verifyEmailCode(EMAIL, CODE, options())).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  it("期限切れのコードでは失敗する", async () => {
    await issue();
    now += CODE_TTL_SECONDS - 1;
    // 期限の直前はまだ使える（このあとの検証のため、違うコードで確かめる）
    expect(await verifyEmailCode(EMAIL, "000000", options())).toEqual({
      ok: false,
      reason: "mismatch",
    });
    now += 1;
    expect(await verifyEmailCode(EMAIL, CODE, options())).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("使用済みのコードでは失敗する", async () => {
    await issue();
    expect((await verifyEmailCode(EMAIL, CODE, options())).ok).toBe(true);
    expect(await verifyEmailCode(EMAIL, CODE, options())).toEqual({
      ok: false,
      reason: "consumed",
    });
  });

  it(`${MAX_ATTEMPTS}回まで入力でき、上限に達したら正しいコードでも失敗する`, async () => {
    const { id } = await issue();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      expect(await verifyEmailCode(EMAIL, "000000", options())).toEqual({
        ok: false,
        reason: "mismatch",
      });
    }
    expect(await verifyEmailCode(EMAIL, CODE, options())).toEqual({
      ok: false,
      reason: "too_many_attempts",
    });
    // 上限のあとは回数を増やさず、使用済みにもしない
    expect(await row(id)).toEqual({
      attempt_count: MAX_ATTEMPTS,
      consumed_at: null,
    });
  });

  it(`${MAX_ATTEMPTS}回目の入力が正しければ成功する`, async () => {
    const { id } = await issue();
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      await verifyEmailCode(EMAIL, "000000", options());
    }
    expect(await verifyEmailCode(EMAIL, CODE, options())).toEqual({
      ok: true,
      id,
    });
  });

  it("同時に入力しても、上限を越えて照合しない", async () => {
    const { id } = await issue();
    const results = await Promise.all(
      Array.from({ length: MAX_ATTEMPTS + 3 }, () =>
        verifyEmailCode(EMAIL, "000000", options()),
      ),
    );
    expect(
      results.filter((r) => !r.ok && r.reason === "mismatch"),
    ).toHaveLength(MAX_ATTEMPTS);
    expect((await row(id))?.attempt_count).toBe(MAX_ATTEMPTS);
  });

  it("正しいコードを同時に入力しても、通るのは1回だけ", async () => {
    const { id } = await issue();
    const results = await Promise.all([
      verifyEmailCode(EMAIL, CODE, options()),
      verifyEmailCode(EMAIL, CODE, options()),
    ]);
    expect(results).toContainEqual({ ok: true, id });
    expect(results).toContainEqual({ ok: false, reason: "consumed" });
  });

  it("照合のあいだに新しいコードが発行されたら、前のコードでは通らない", async () => {
    const { id } = await issue("111111");
    // 使用済みにする直前に、同じ宛先へ新しいコードを差し込む
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key !== "prepare") return Reflect.get(target, key);
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.startsWith("UPDATE email_codes SET consumed_at"))
            return statement;
          return {
            bind: (...values: unknown[]) => ({
              run: async () => {
                now += 61;
                await issue("222222");
                return statement.bind(...values).run();
              },
            }),
          };
        };
      },
    });
    expect(
      await verifyEmailCode(EMAIL, "111111", { ...options(), db }),
    ).toEqual({ ok: false, reason: "superseded" });
    expect((await row(id))?.consumed_at).toBeNull();
  });

  it("新しいコードを発行したら、前のコードでは通らない", async () => {
    await issue("111111");
    now += 61;
    const { id } = await issue("222222");
    expect(await verifyEmailCode(EMAIL, "111111", options())).toEqual({
      ok: false,
      reason: "mismatch",
    });
    expect(await verifyEmailCode(EMAIL, "222222", options())).toEqual({
      ok: true,
      id,
    });
  });
});
