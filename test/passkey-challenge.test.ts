import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CHALLENGE_BYTES,
  CHALLENGE_TTL_SECONDS,
  consumeChallenge,
  generateChallenge,
  hashChallenge,
  issueChallenge,
} from "../src/verifiers/passkey/challenge";

let now = 1_700_000_000;

const options = () => ({ db: env.DB, now: () => now });

const row = async (challenge: string) =>
  env.DB.prepare(
    "SELECT expires_at, consumed_at FROM passkey_challenges WHERE challenge_hash = ?",
  )
    .bind(await hashChallenge(challenge))
    .first<{ expires_at: number; consumed_at: number | null }>();

beforeEach(async () => {
  now = 1_700_000_000;
  await env.DB.prepare("DELETE FROM passkey_challenges").run();
});

describe("generateChallenge", () => {
  it("32バイトの乱数を base64url（43文字）で返し、毎回違う", () => {
    const a = generateChallenge();
    const b = generateChallenge();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(CHALLENGE_BYTES).toBe(32);
    expect(a).not.toBe(b);
  });
});

describe("issueChallenge", () => {
  it("ハッシュだけを期限つきで置き、平文のチャレンジは D1 に置かない", async () => {
    const { challenge, expiresAt } = await issueChallenge(options());
    expect(expiresAt).toBe(now + CHALLENGE_TTL_SECONDS);
    expect(await row(challenge)).toEqual({
      expires_at: expiresAt,
      consumed_at: null,
    });
    const plain = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM passkey_challenges WHERE challenge_hash = ?",
    )
      .bind(challenge)
      .first<{ n: number }>();
    expect(plain?.n).toBe(0);
  });
});

describe("consumeChallenge", () => {
  it("1回目の消費は成功し、2回目は失敗する", async () => {
    const { challenge } = await issueChallenge(options());
    now += 30;
    expect(await consumeChallenge(challenge, options())).toEqual({ ok: true });
    expect((await row(challenge))?.consumed_at).toBe(now);
    now += 1;
    expect(await consumeChallenge(challenge, options())).toEqual({
      ok: false,
      reason: "consumed",
    });
  });

  it("同時に2回消費しても、成功するのは1回だけ", async () => {
    const { challenge } = await issueChallenge(options());
    const results = await Promise.all([
      consumeChallenge(challenge, options()),
      consumeChallenge(challenge, options()),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it("期限切れのチャレンジの消費は失敗し、使用済みにしない", async () => {
    const { challenge } = await issueChallenge(options());
    now += CHALLENGE_TTL_SECONDS;
    expect(await consumeChallenge(challenge, options())).toEqual({
      ok: false,
      reason: "expired",
    });
    expect((await row(challenge))?.consumed_at).toBeNull();
  });

  it("期限の1秒前までは消費できる", async () => {
    const { challenge } = await issueChallenge(options());
    now += CHALLENGE_TTL_SECONDS - 1;
    expect(await consumeChallenge(challenge, options())).toEqual({ ok: true });
  });

  it("発行していないチャレンジの消費は失敗する", async () => {
    expect(await consumeChallenge(generateChallenge(), options())).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});
