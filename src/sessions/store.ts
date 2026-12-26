import {
  type AuthAssurance,
  type AuthMethod,
  CONTRACT_VERSION,
  type LogoutResponse,
  type VerifyFailureReason,
  type VerifySessionResponse,
} from "../contract";
import { recordEvent } from "../events/record";
import type { PrincipalLedger, SessionPolicy } from "../principals/types";
import type { DocumentType } from "../recovery";
import {
  generateSessionId,
  hashSessionId,
  sessionIdLookupHashes,
} from "./token";

/** 今の時刻（UNIX エポック秒）を返す関数。テストで差し替える */
type Clock = () => number;
const systemClock: Clock = () => Math.floor(Date.now() / 1000);

export type SessionStoreOptions = {
  now?: Clock;
  /** 主体の台帳の差し込み口。渡されたときだけ同時セッションの上限と無操作タイムアウトを守る */
  ledger?: PrincipalLedger;
};

export type CreateSessionInput = {
  sub: string;
  service: string;
  amr: AuthMethod;
  /** 認証の段階。省略時は低い段階（`'email'`） */
  assurance?: AuthAssurance;
  /** 認証が成功した時刻（UNIX エポック秒） */
  authTime: number;
  /** 作成からの絶対の有効期限（秒） */
  ttlSeconds: number;
};

export type CreatedSession = {
  /** クライアントに渡す平文のトークン。D1 にはハッシュだけを置く */
  token: string;
  /** 保存した行の ID（トークンのハッシュ）。失効の操作に使う */
  id: string;
  expiresAt: number;
};

type SessionRow = {
  id: string;
  sub: string;
  service: string;
  amr: AuthMethod;
  assurance: AuthAssurance;
  auth_time: number;
  last_active_at: number;
  expires_at: number;
  revoked_at: number | null;
};

const fail = (reason: VerifyFailureReason): VerifySessionResponse => ({
  valid: false,
  reason,
  version: CONTRACT_VERSION,
});

/**
 * セッションの作成・検証・ログアウト・失効（docs/contract.md の 1.1、1.2、2.）。
 * トークンは平文で持たず、`sessions.id` にはハッシュ（hashSessionId）を入れる。
 * 引き当ては、SHA-384 に替える前（#330）の SHA-256 の行も対象にする（sessionIdLookupHashes）。
 * 作成は `login`、ログアウトは `logout`、失効は `session_revoke`、
 * 同時セッションの上限で切ったときは `session_limit_exceeded`、
 * 無操作で切ったときは `session_timeout` として auth_events に残す（docs/events.md）。
 * 記録するのは行を変えたときだけ。失効させるものがなかった操作は残さない。
 */
export class SessionStore {
  private readonly now: Clock;
  private readonly ledger?: PrincipalLedger;

  constructor(
    private readonly db: D1Database,
    options: SessionStoreOptions = {},
  ) {
    this.now = options.now ?? systemClock;
    this.ledger = options.ledger;
  }

  async create(input: CreateSessionInput): Promise<CreatedSession> {
    const now = this.now();
    if (this.ledger) {
      await this.enforceConcurrencyLimit(input, now);
    }
    const token = generateSessionId();
    const id = await hashSessionId(token);
    const expiresAt = now + input.ttlSeconds;
    const assurance: AuthAssurance = input.assurance ?? "email";
    await this.db
      .prepare(
        "INSERT INTO sessions (id, sub, service, amr, assurance, auth_time, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        id,
        input.sub,
        input.service,
        input.amr,
        assurance,
        input.authTime,
        now,
        now,
        expiresAt,
      )
      .run();
    await recordEvent(this.db, {
      type: "login",
      principalId: input.sub,
      service: input.service,
      method: input.amr,
      result: "success",
      occurredAt: now,
    });
    return { token, id, expiresAt };
  }

  /** トークンを確かめる。別のサービスのセッションは、ないものとして `unknown` を返す */
  async verify(token: string, service: string): Promise<VerifySessionResponse> {
    if (token === "") return fail("unknown");
    let row: SessionRow | null;
    try {
      row = await this.db
        .prepare(
          "SELECT id, sub, service, amr, assurance, auth_time, last_active_at, expires_at, revoked_at FROM sessions WHERE id IN (?, ?)",
        )
        .bind(...(await sessionIdLookupHashes(token)))
        .first<SessionRow>();
    } catch {
      return fail("unknown");
    }
    if (!row || row.service !== service) return fail("unknown");
    if (row.revoked_at !== null) {
      const reasonEvent = await this.db
        .prepare(
          "SELECT event_type FROM auth_events WHERE event_type IN ('session_limit_exceeded', 'session_timeout') AND sub = ? AND service = ? AND created_at = ? LIMIT 1",
        )
        .bind(row.sub, row.service, row.revoked_at)
        .first<{ event_type: string }>();
      if (reasonEvent?.event_type === "session_limit_exceeded") {
        return fail("limit_exceeded");
      }
      if (reasonEvent?.event_type === "session_timeout") {
        return fail("idle_timeout");
      }
      return fail("revoked");
    }
    const now = this.now();
    if (row.expires_at <= now) return fail("expired");
    if (this.ledger) {
      const idleFailure = await this.enforceIdleTimeout(row, now);
      if (idleFailure) return idleFailure;
    }
    const profile = await this.db
      .prepare("SELECT name FROM principal_profiles WHERE sub = ?")
      .bind(row.sub)
      .first<{ name: string }>();
    return {
      valid: true,
      sub: row.sub,
      ...(profile ? { name: profile.name } : {}),
      service: row.service,
      amr: row.amr,
      assurance: row.assurance,
      auth_time: row.auth_time,
      expires_at: row.expires_at,
      version: CONTRACT_VERSION,
    };
  }

  /** 利用者のログアウト。まだ有効だったセッションを失効させたときだけ `revoked: true` */
  async logout(token: string, service: string): Promise<LogoutResponse> {
    if (token === "") return { revoked: false, version: CONTRACT_VERSION };
    const now = this.now();
    const row = await this.db
      .prepare(
        "UPDATE sessions SET revoked_at = ? WHERE id IN (?, ?) AND service = ? AND revoked_at IS NULL AND expires_at > ? RETURNING sub, amr",
      )
      .bind(now, ...(await sessionIdLookupHashes(token)), service, now)
      .first<{ sub: string; amr: AuthMethod }>();
    if (!row) return { revoked: false, version: CONTRACT_VERSION };
    await recordEvent(this.db, {
      type: "logout",
      principalId: row.sub,
      service,
      method: row.amr,
      result: "success",
      occurredAt: now,
    });
    return { revoked: true, version: CONTRACT_VERSION };
  }

  /** 行の ID（トークンのハッシュ）でセッションを失効させる。運営者の操作などから使う */
  async revoke(id: string): Promise<boolean> {
    const now = this.now();
    const row = await this.db
      .prepare(
        "UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL RETURNING sub, service, amr",
      )
      .bind(now, id)
      .first<{ sub: string; service: string; amr: AuthMethod }>();
    if (!row) return false;
    await recordEvent(this.db, {
      type: "session_revoke",
      principalId: row.sub,
      service: row.service,
      method: row.amr,
      result: "success",
      occurredAt: now,
    });
    return true;
  }

  /**
   * 対面での本人確認に基づき、有効なセッションの認証段階を `'in_person'` に上げる（#305）。
   * 失効済みまたは期限切れのセッションは更新せず `false` を返す。
   */
  async elevateAssurance(
    id: string,
    input: { verifiedBy: string; documentType: DocumentType },
  ): Promise<boolean> {
    const now = this.now();
    const row = await this.db
      .prepare(
        "UPDATE sessions SET assurance = 'in_person' WHERE id = ? AND revoked_at IS NULL AND expires_at > ? RETURNING sub, service, amr",
      )
      .bind(id, now)
      .first<{ sub: string; service: string; amr: AuthMethod }>();
    if (!row) return false;
    await recordEvent(this.db, {
      type: "recovery_verify",
      principalId: row.sub,
      actorSub: input.verifiedBy,
      documentType: input.documentType,
      service: row.service,
      method: row.amr,
      result: "success",
      occurredAt: now,
    });
    return true;
  }

  /** 主体の未失効セッションをすべて失効させ、失効した件数を返す（回復コード使用時など） */
  async revokeAllForPrincipal(sub: string): Promise<number> {
    const now = this.now();
    const { results } = await this.db
      .prepare(
        "UPDATE sessions SET revoked_at = ? WHERE sub = ? AND revoked_at IS NULL RETURNING service, amr",
      )
      .bind(now, sub)
      .all<{ service: string; amr: AuthMethod }>();
    for (const row of results) {
      await recordEvent(this.db, {
        type: "session_revoke",
        principalId: sub,
        service: row.service,
        method: row.amr,
        result: "success",
        occurredAt: now,
      });
    }
    return results.length;
  }

  private async enforceIdleTimeout(
    row: SessionRow,
    now: number,
  ): Promise<VerifySessionResponse | null> {
    if (!this.ledger) return null;
    let policy: SessionPolicy;
    try {
      const result = await this.ledger.getSessionPolicy(row.sub, row.service);
      if (!result.ok) return fail("unknown");
      policy = result.value;
    } catch {
      return fail("unknown");
    }

    if (now - row.last_active_at >= policy.idle_timeout_seconds) {
      const revoked = await this.db
        .prepare(
          "UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL RETURNING amr",
        )
        .bind(now, row.id)
        .first<{ amr: AuthMethod }>();
      if (revoked) {
        await recordEvent(this.db, {
          type: "session_timeout",
          principalId: row.sub,
          service: row.service,
          method: revoked.amr,
          result: "success",
          occurredAt: now,
        });
      }
      return fail("idle_timeout");
    }

    if (row.last_active_at < now) {
      await this.db
        .prepare(
          "UPDATE sessions SET last_active_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?",
        )
        .bind(now, row.id, now)
        .run();
    }
    return null;
  }

  private async enforceConcurrencyLimit(
    input: CreateSessionInput,
    now: number,
  ): Promise<void> {
    if (!this.ledger) return;
    let policy: SessionPolicy;
    try {
      const result = await this.ledger.getSessionPolicy(
        input.sub,
        input.service,
      );
      if (!result.ok) {
        throw new Error(
          `台帳からセッションの上限を取れませんでした: ${result.error.error_code}`,
        );
      }
      policy = result.value;
    } catch (error) {
      await recordEvent(this.db, {
        type: "login",
        principalId: input.sub,
        service: input.service,
        method: input.amr,
        result: "failure",
        occurredAt: now,
      });
      throw error;
    }

    const limit = policy.max_concurrent_sessions;
    if (limit <= 0) {
      await recordEvent(this.db, {
        type: "login",
        principalId: input.sub,
        service: input.service,
        method: input.amr,
        result: "failure",
        occurredAt: now,
      });
      throw new Error(
        `同時セッションの上限が ${limit} のため、セッションを作れません`,
      );
    }

    // これから 1 つ作るため、残してよい有効なセッションは limit - 1 個まで
    const { results: active } = await this.db
      .prepare(
        "SELECT id FROM sessions WHERE sub = ? AND service = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at ASC, id ASC",
      )
      .bind(input.sub, input.service, now)
      .all<{ id: string }>();

    const excess = active.length - (limit - 1);
    if (excess <= 0) return;

    for (const old of active.slice(0, excess)) {
      const revoked = await this.db
        .prepare(
          "UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL RETURNING amr",
        )
        .bind(now, old.id)
        .first<{ amr: AuthMethod }>();
      if (revoked) {
        await recordEvent(this.db, {
          type: "session_limit_exceeded",
          principalId: input.sub,
          service: input.service,
          method: revoked.amr,
          result: "success",
          occurredAt: now,
        });
      }
    }
  }
}
