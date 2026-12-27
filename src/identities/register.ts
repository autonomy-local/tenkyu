import type { RegisterIdentityFailureReason } from "../contract";
import { recordEvent } from "../events/record";
import { link } from "./index";

export const EMAIL_CODE_PROVIDER = "email_code";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;

export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();

export const isValidEmail = (email: string): boolean =>
  email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email);

/** 許可されたサービスの環境変数（カンマ区切り）を集合にする。未設定・空なら空集合（全拒否） */
export const parseAllowedServices = (raw: string | undefined): Set<string> => {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== ""),
  );
};

export type RegisterEmailIdentityInput = {
  db: D1Database;
  email: string;
  principalId: string;
  service: string;
  /** 登録を許可するサービス識別子の集合 */
  allowedServices: ReadonlySet<string>;
  /** 正規化済みメールアドレスを provider_subject 用のハッシュにする関数 */
  hashEmail: (normalizedEmail: string) => Promise<string>;
  /** 今の時刻（UNIX エポック秒）。テストで差し替える */
  now?: () => number;
  /** 行の ID の作り方。テストで差し替える */
  newId?: () => string;
};

export type RegisterEmailIdentityResult =
  | { ok: true; principalId: string; created: boolean }
  | { ok: false; reason: RegisterIdentityFailureReason };

/**
 * 他のサービスから `email_code` の認証手段を主体へ事前に結び付ける（#214）。
 * - 許可リストにないサービスは `forbidden` で拒み、DB へは書かない（監査記録は残す）
 * - 同じ `principalId` へ既に有効な結び付けがある場合は冪等に成功（`created: false`）
 * - 別の `principalId` に結び付いている場合は `already_linked`、無効化済みなら `identity_disabled`
 * - 成否を `auth_events`（`admin_action`）に記録する（メールアドレスは含めない）
 */
export const registerEmailIdentity = async (
  input: RegisterEmailIdentityInput,
): Promise<RegisterEmailIdentityResult> => {
  const now = (input.now ?? (() => Math.floor(Date.now() / 1000)))();
  const service = input.service.trim();
  const principalId = input.principalId.trim();
  const email = normalizeEmail(input.email);

  const record = async (
    result: "success" | "failure",
    sub: string | undefined,
  ) => {
    await recordEvent(input.db, {
      type: "admin_action",
      principalId: sub,
      service: service || "unknown",
      method: EMAIL_CODE_PROVIDER,
      result,
      occurredAt: now,
    });
  };

  if (service === "" || principalId === "" || !isValidEmail(email)) {
    await record("failure", principalId || undefined);
    return { ok: false, reason: "invalid_request" };
  }

  if (!input.allowedServices.has(service)) {
    await record("failure", undefined);
    return { ok: false, reason: "forbidden" };
  }

  const emailHash = await input.hashEmail(email);
  const linked = await link(
    input.db,
    principalId,
    EMAIL_CODE_PROVIDER,
    emailHash,
    {
      now: () => now,
      newId: input.newId,
    },
  );
  if (linked.ok) {
    await record("success", principalId);
    return { ok: true, principalId, created: true };
  }

  const existing = await input.db
    .prepare(
      "SELECT sub, disabled_at FROM identities WHERE provider = ? AND provider_subject = ?",
    )
    .bind(EMAIL_CODE_PROVIDER, emailHash)
    .first<{ sub: string; disabled_at: number | null }>();

  if (!existing) {
    await record("failure", principalId);
    return { ok: false, reason: "already_linked" };
  }
  if (existing.disabled_at !== null) {
    await record("failure", principalId);
    return { ok: false, reason: "identity_disabled" };
  }
  if (existing.sub === principalId) {
    await record("success", principalId);
    return { ok: true, principalId, created: false };
  }

  await record("failure", principalId);
  return { ok: false, reason: "already_linked" };
};
