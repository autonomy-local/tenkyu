import { Hono } from "hono";
import { isDocumentType, issueRecoveryCode } from "../recovery";
import type { AccessVariables } from "./access";

type Bindings = { DB: D1Database };

export type AdminRecoveryOptions = {
  /** 今の時刻（UNIX エポック秒）。テストで差し替える */
  now?: () => number;
  /** 回復コードの有効期限（秒）。テストで差し替える */
  ttlSeconds?: number;
  /** コードの作り方。テストで差し替える */
  newCode?: () => string;
};

/**
 * 管理の口：対面での本人確認に基づく回復コードの発行（#270）。
 * - `POST /principals/:id/recovery-codes`：本人確認書類の種類を受け取り、
 *   その主体に対する一度限りの回復コードを発行して1回だけ返す。
 *   書類番号や個人番号（マイナンバー）は受け取らず、保存もしない。
 * Access の JWT（accessAuth）と管理用のホスト名（adminHostOnly）は、これを載せる側で前に付ける。
 */
export const adminRecoveryRoutes = (options: AdminRecoveryOptions = {}) => {
  const routes = new Hono<{
    Bindings: Bindings;
    Variables: Partial<AccessVariables>;
  }>();

  routes.post("/principals/:id/recovery-codes", async (c) => {
    const issuedBy = c.get("accessIdentity")?.sub;
    if (!issuedBy) {
      return c.json({ error: "unauthorized" }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (typeof body !== "object" || body === null) {
      return c.json({ error: "invalid_request" }, 400);
    }

    const { document_type: documentType } = body as Record<string, unknown>;
    if (typeof documentType !== "string" || !isDocumentType(documentType)) {
      return c.json({ error: "invalid_document_type" }, 400);
    }

    const sub = c.req.param("id").trim();
    if (!sub) {
      return c.json({ error: "invalid_principal_id" }, 400);
    }

    const issued = await issueRecoveryCode(c.env.DB, {
      sub,
      issuedBy,
      documentType,
      ttlSeconds: options.ttlSeconds,
      now: options.now,
      newCode: options.newCode,
    });

    return c.json(
      {
        id: issued.id,
        code: issued.code,
        expires_at: issued.expiresAt,
        document_type: issued.documentType,
      },
      201,
      { "Cache-Control": "no-store" },
    );
  });

  return routes;
};
