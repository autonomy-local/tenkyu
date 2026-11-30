import { Hono } from "hono";
import {
  CONTRACT_VERSION,
  type LogoutResponse,
  type VerifySessionResponse,
} from "../contract";
import { SessionStore } from "../sessions/store";

type ContractEnv = { Bindings: { DB: D1Database } };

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
    ? await new SessionStore(c.env.DB).verify(input.token, input.service)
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
