import { Hono } from "hono";
import {
  CONTRACT_VERSION,
  type LogoutResponse,
  type LookupIdentityResponse,
  type RegisterIdentityFailureReason,
  type RegisterIdentityResponse,
  type VerifySessionResponse,
} from "../contract";
import { recordEvent } from "../events/record";
import { lookupEmailIdentity } from "../identities/lookup";
import {
  parseAllowedServices,
  registerEmailIdentity,
} from "../identities/register";
import { type PrincipalsEnv, selectPrincipalLedger } from "../principals";
import { SessionStore } from "../sessions/store";
import { hashDestination } from "../verifiers/email-code/issue";

type ContractEnv = {
  Bindings: PrincipalsEnv & {
    DB: D1Database;
    EMAIL_HASH_KEY?: string;
    /** identity の事前登録を許すサービス識別子（カンマ区切り）。未設定は全拒否 */
    IDENTITY_REGISTER_ALLOWED_SERVICES?: string;
  };
};

/**
 * 各サービスが Service Binding で呼ぶ口（docs/contract.md の 1.1、1.2）。
 * 要求も返り値も JSON。`/auth/*` の転送（1.3、今-18a）とは道を分け、利用者のブラウザから転送で届かないようにする。
 */
export const contract = new Hono<ContractEnv>();

type ContractRequest = { token: string; service: string };

/** 本文を読み、`token` と `service` が文字列でそろっていれば返す。そろわなければ null */
const readRequest = async (
  request: Request,
): Promise<ContractRequest | null> => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { token, service } = body as Record<string, unknown>;
  if (typeof token !== "string" || typeof service !== "string") return null;
  if (service === "") return null;
  return { token, service };
};

// 検証の結果はサービスの側が覚える（docs/contract.md の3）。途中には残さない
const NO_STORE = { "Cache-Control": "no-store" };

// 1.1 セッションの検証。形の崩れた要求は、判定できないものとして `unknown` を返す（docs/contract.md の2）
contract.post("/verify", async (c) => {
  const input = await readRequest(c.req.raw);
  const result: VerifySessionResponse = input
    ? await new SessionStore(c.env.DB, {
        ledger: selectPrincipalLedger(c.env),
      }).verify(input.token, input.service)
    : { valid: false, reason: "unknown", version: CONTRACT_VERSION };
  return c.json(result, 200, NO_STORE);
});

// 1.2 ログアウト。形の崩れた要求は、失効させたものがないとして `revoked: false` を返す
contract.post("/logout", async (c) => {
  const input = await readRequest(c.req.raw);
  const result: LogoutResponse = input
    ? await new SessionStore(c.env.DB).logout(input.token, input.service)
    : { revoked: false, version: CONTRACT_VERSION };
  return c.json(result, 200, NO_STORE);
});

const hashEmailWith =
  (key: string | undefined) =>
  (normalizedEmail: string): Promise<string> => {
    if (!key) throw new Error("EMAIL_HASH_KEY が空です");
    return hashDestination(normalizedEmail, key);
  };

type ParsedRegisterRequest =
  | { ok: true; email: string; principalId: string; service: string }
  | { ok: false; service: string };

const readRegisterRequest = async (
  request: Request,
): Promise<ParsedRegisterRequest> => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, service: "unknown" };
  }
  if (typeof body !== "object" || body === null) {
    return { ok: false, service: "unknown" };
  }
  const { email, principalId, service } = body as Record<string, unknown>;
  const safeService =
    typeof service === "string" && service.trim() !== ""
      ? service.trim()
      : "unknown";
  if (
    typeof email !== "string" ||
    typeof principalId !== "string" ||
    typeof service !== "string"
  ) {
    return { ok: false, service: safeService };
  }
  return { ok: true, email, principalId, service };
};

const REGISTER_FAILURE_STATUS: Record<
  RegisterIdentityFailureReason,
  400 | 403 | 409
> = {
  invalid_request: 400,
  forbidden: 403,
  already_linked: 409,
  identity_disabled: 409,
};

/**
 * 1.4 認証手段（identity）の登録（`POST /identities/register`、#214）。
 * 他のサービスが Mizucho で作成した主体に、事前のメールアドレスを結び付ける。
 */
export const identityContract = new Hono<ContractEnv>();

identityContract.post("/register", async (c) => {
  const input = await readRegisterRequest(c.req.raw);
  if (!input.ok) {
    await recordEvent(c.env.DB, {
      type: "admin_action",
      service: input.service,
      method: "email_code",
      result: "failure",
      occurredAt: Math.floor(Date.now() / 1000),
    });
    const body: RegisterIdentityResponse = {
      ok: false,
      reason: "invalid_request",
      version: CONTRACT_VERSION,
    };
    return c.json(body, 400, NO_STORE);
  }
  const result = await registerEmailIdentity({
    db: c.env.DB,
    email: input.email,
    principalId: input.principalId,
    service: input.service,
    allowedServices: parseAllowedServices(
      c.env.IDENTITY_REGISTER_ALLOWED_SERVICES,
    ),
    hashEmail: hashEmailWith(c.env.EMAIL_HASH_KEY),
  });
  if (!result.ok) {
    const body: RegisterIdentityResponse = {
      ok: false,
      reason: result.reason,
      version: CONTRACT_VERSION,
    };
    return c.json(body, REGISTER_FAILURE_STATUS[result.reason], NO_STORE);
  }
  const body: RegisterIdentityResponse = {
    ok: true,
    principalId: result.principalId,
    created: result.created,
    version: CONTRACT_VERSION,
  };
  return c.json(body, 200, NO_STORE);
});

/**
 * 1.5 メールアドレスからの主体の照会（`POST /identities/lookup`）。
 * 許可するサービスは、認証手段の登録（1.4）と同じ設定で限る
 */
identityContract.post("/lookup", async (c) => {
  let input: { email?: unknown; service?: unknown } | null;
  try {
    input = await c.req.json();
  } catch {
    input = null;
  }
  const result = await lookupEmailIdentity({
    db: c.env.DB,
    email: input?.email,
    service: input?.service,
    allowedServices: parseAllowedServices(
      c.env.IDENTITY_REGISTER_ALLOWED_SERVICES,
    ),
    hashEmail: hashEmailWith(c.env.EMAIL_HASH_KEY),
  });
  const body: LookupIdentityResponse = { ...result, version: CONTRACT_VERSION };
  const status = result.ok ? 200 : result.reason === "forbidden" ? 403 : 400;
  return c.json(body, status, NO_STORE);
});
