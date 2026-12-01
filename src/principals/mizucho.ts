import { log } from "../log";
import type {
  CreatedPrincipal,
  LedgerError,
  LedgerErrorCode,
  LedgerResult,
  PrincipalLedger,
  PrincipalRecord,
  SessionPolicy,
} from "./types";

export const DEFAULT_MIZUCHO_BASE_URL = "https://ledger.internal";
export const DEFAULT_MIZUCHO_TIMEOUT_MS = 5_000;

export type MizuchoPrincipalLedgerOptions = {
  /** 呼び出し先の基底 URL（Service Binding のホスト名。既定は https://ledger.internal） */
  baseUrl?: string;
  /** 応答を待つ上限（ミリ秒。既定は 5000） */
  timeoutMs?: number;
};

const KNOWN_ERROR_CODES = new Set<LedgerErrorCode>([
  "principal_not_found",
  "invalid_principal_id",
  "service_not_allowed",
  "rate_limit_exceeded",
  "internal_error",
]);

const internalError = (): { ok: false; error: LedgerError } => ({
  ok: false,
  error: { error_code: "internal_error" },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isKnownErrorCode = (value: unknown): value is LedgerErrorCode =>
  typeof value === "string" && KNOWN_ERROR_CODES.has(value as LedgerErrorCode);

const parseErrorBody = (body: unknown): { ok: false; error: LedgerError } => {
  if (!isRecord(body) || !isKnownErrorCode(body.error_code)) {
    return internalError();
  }
  return {
    ok: false,
    error:
      typeof body.message === "string"
        ? { error_code: body.error_code, message: body.message }
        : { error_code: body.error_code },
  };
};

const parseCreatedPrincipal = (body: unknown): CreatedPrincipal | null => {
  if (
    !isRecord(body) ||
    typeof body.principal_id !== "string" ||
    body.principal_id === "" ||
    body.status !== "active" ||
    !isFiniteNumber(body.created_at)
  ) {
    return null;
  }
  return {
    principal_id: body.principal_id,
    status: "active",
    created_at: body.created_at,
  };
};

const parsePrincipalRecord = (body: unknown): PrincipalRecord | null => {
  if (
    !isRecord(body) ||
    typeof body.principal_id !== "string" ||
    body.principal_id === "" ||
    (body.status !== "active" && body.status !== "suspended")
  ) {
    return null;
  }
  return {
    principal_id: body.principal_id,
    status: body.status,
  };
};

const parseSessionPolicy = (body: unknown): SessionPolicy | null => {
  if (
    !isRecord(body) ||
    !isFiniteNumber(body.max_concurrent_sessions) ||
    !isFiniteNumber(body.idle_timeout_seconds)
  ) {
    return null;
  }
  return {
    max_concurrent_sessions: body.max_concurrent_sessions,
    idle_timeout_seconds: body.idle_timeout_seconds,
  };
};

/**
 * 主体の台帳の差し込み口（docs/ledger-contract.md）の、Mizucho を Service Binding（LEDGER）で呼ぶ中身。
 * 通信の失敗・タイムアウト・想定外の応答は安全側（internal_error）に倒す。
 */
export class MizuchoPrincipalLedger implements PrincipalLedger {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly ledger: Fetcher,
    options: MizuchoPrincipalLedgerOptions = {},
  ) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_MIZUCHO_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = options.timeoutMs ?? DEFAULT_MIZUCHO_TIMEOUT_MS;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit,
    parseSuccess: (body: unknown) => T | null,
  ): Promise<LedgerResult<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const isAbort = (err: unknown): boolean =>
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError");
    try {
      let response: Response;
      try {
        response = await this.ledger.fetch(`${this.baseUrl}${path}`, {
          ...init,
          signal: controller.signal,
        });
      } catch (err) {
        log("error", {
          event: "ledger_call",
          result: "failure",
          reason: isAbort(err) ? "timeout" : "network",
        });
        return internalError();
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch (err) {
        log("error", {
          event: "ledger_call",
          result: "failure",
          reason: isAbort(err) ? "timeout" : `invalid_json_${response.status}`,
        });
        return internalError();
      }

      if (!response.ok) {
        const parsed = parseErrorBody(body);
        if (
          response.status >= 500 ||
          parsed.error.error_code === "internal_error"
        ) {
          log("error", {
            event: "ledger_call",
            result: "failure",
            reason: `http_${response.status}`,
          });
        }
        return parsed;
      }

      const value = parseSuccess(body);
      if (value === null) {
        log("error", {
          event: "ledger_call",
          result: "failure",
          reason: "invalid_response",
        });
        return internalError();
      }
      return { ok: true, value };
    } finally {
      clearTimeout(timer);
    }
  }

  async createPrincipal(): Promise<LedgerResult<CreatedPrincipal>> {
    return this.requestJson(
      "/principals",
      { method: "POST" },
      parseCreatedPrincipal,
    );
  }

  async getPrincipal(
    principalId: string,
  ): Promise<LedgerResult<PrincipalRecord>> {
    if (!principalId) {
      return { ok: false, error: { error_code: "invalid_principal_id" } };
    }
    return this.requestJson(
      `/principals/${encodeURIComponent(principalId)}`,
      { method: "GET" },
      parsePrincipalRecord,
    );
  }

  async getSessionPolicy(
    principalId: string,
    service: string,
  ): Promise<LedgerResult<SessionPolicy>> {
    if (!principalId) {
      return { ok: false, error: { error_code: "invalid_principal_id" } };
    }
    return this.requestJson(
      `/principals/${encodeURIComponent(principalId)}/session-policy?service=${encodeURIComponent(service)}`,
      { method: "GET" },
      parseSessionPolicy,
    );
  }
}
