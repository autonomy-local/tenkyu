import { Hono } from "hono";
import { SERVICE_HEADER } from "../contract";
import { type PrincipalsEnv, selectPrincipalLedger } from "../principals";
import { readSessionCookie } from "../sessions/cookie";
import { SessionStore } from "../sessions/store";
import { csrfProtection, issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { PasskeysPage } from "../ui/passkeys";
import {
  deletePasskey,
  listPasskeys,
  renamePasskey,
} from "../verifiers/passkey/manage";

type PasskeysEnv = {
  Bindings: PrincipalsEnv & {
    DB: D1Database;
  };
  Variables: {
    principalId: string;
    service: string;
  };
};

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * ログイン済みの利用者向けのパスキー管理の口（`/auth/passkeys/*`）。
 * セッションのクッキーを確かめ、自分のパスキーだけの一覧・名前の変更・削除を受け付ける。
 */
export const passkeys = new Hono<PasskeysEnv>();

passkeys.use("*", async (c, next) => {
  const service = c.req.header(SERVICE_HEADER);
  if (!service) return c.text("Bad Request", 400, NO_STORE);
  const token = readSessionCookie(c.req.raw);
  if (!token) return c.json({ error: "unauthorized" }, 401, NO_STORE);
  const verified = await new SessionStore(c.env.DB, {
    ledger: selectPrincipalLedger(c.env),
  }).verify(token, service);
  if (!verified.valid) return c.json({ error: "unauthorized" }, 401, NO_STORE);
  c.set("principalId", verified.sub);
  c.set("service", verified.service);
  await next();
});

// 自分のパスキーの一覧（HTML 画面、または JSON）
passkeys.get("/", async (c) => {
  const rows = await listPasskeys({
    db: c.env.DB,
    principalId: c.get("principalId"),
  });
  if (c.req.header("Accept")?.includes("text/html")) {
    const csrfToken = issueCsrfToken(c);
    c.header("Cache-Control", "no-store");
    return c.html(
      await renderPage(PasskeysPage({ csrfToken, passkeys: rows })),
    );
  }
  return c.json({ passkeys: rows }, 200, NO_STORE);
});

// HTML フォームからのパスキーの名前変更（CSRF 保護つき）
passkeys.post("/:id/rename", csrfProtection(), async (c) => {
  const form = await c.req.parseBody();
  const name = typeof form.name === "string" ? form.name : "";
  const principalId = c.get("principalId");

  const result = await renamePasskey({
    db: c.env.DB,
    principalId,
    passkeyId: c.req.param("id"),
    name,
  });

  const rows = await listPasskeys({ db: c.env.DB, principalId });
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");

  if (!result.ok) {
    const status = result.reason === "invalid_name" ? 400 : 404;
    const error =
      result.reason === "invalid_name"
        ? "パスキーの名前を入れてください。"
        : "パスキーが見つかりませんでした。";
    return c.html(
      await renderPage(PasskeysPage({ csrfToken, passkeys: rows, error })),
      status,
    );
  }

  return c.html(
    await renderPage(
      PasskeysPage({
        csrfToken,
        passkeys: rows,
        status: "パスキーの名前を変更しました。",
      }),
    ),
  );
});

// HTML フォームからのパスキーの削除（CSRF 保護つき）
passkeys.post("/:id/delete", csrfProtection(), async (c) => {
  const principalId = c.get("principalId");
  const result = await deletePasskey({
    db: c.env.DB,
    principalId,
    passkeyId: c.req.param("id"),
    service: c.get("service"),
  });

  const rows = await listPasskeys({ db: c.env.DB, principalId });
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");

  if (!result.ok) {
    return c.html(
      await renderPage(
        PasskeysPage({
          csrfToken,
          passkeys: rows,
          error: "パスキーが見つかりませんでした。",
        }),
      ),
      404,
    );
  }

  return c.html(
    await renderPage(
      PasskeysPage({
        csrfToken,
        passkeys: rows,
        status: "パスキーを削除しました。",
      }),
    ),
  );
});

const readName = async (request: Request): Promise<string | null> => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { name } = body as Record<string, unknown>;
  if (typeof name !== "string") return null;
  return name;
};

// 自分のパスキーの名前を変更する
passkeys.patch("/:id", async (c) => {
  const name = await readName(c.req.raw);
  if (name === null) return c.json({ error: "invalid_request" }, 400, NO_STORE);

  const result = await renamePasskey({
    db: c.env.DB,
    principalId: c.get("principalId"),
    passkeyId: c.req.param("id"),
    name,
  });
  if (!result.ok) {
    const status = result.reason === "invalid_name" ? 400 : 404;
    return c.json({ error: result.reason }, status, NO_STORE);
  }
  return c.json({ ok: true }, 200, NO_STORE);
});

// 自分のパスキーを削除する
passkeys.delete("/:id", async (c) => {
  const result = await deletePasskey({
    db: c.env.DB,
    principalId: c.get("principalId"),
    passkeyId: c.req.param("id"),
    service: c.get("service"),
  });
  if (!result.ok) {
    return c.json({ error: result.reason }, 404, NO_STORE);
  }
  return c.json({ ok: true }, 200, NO_STORE);
});
