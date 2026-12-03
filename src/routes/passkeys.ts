import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { SERVICE_HEADER } from "../contract";
import { type PrincipalsEnv, selectPrincipalLedger } from "../principals";
import { readSessionCookie } from "../sessions/cookie";
import { SessionStore } from "../sessions/store";
import { csrfProtection, issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { PasskeyRegisterPage } from "../ui/passkey-register";
import { PasskeysPage } from "../ui/passkeys";
import { sanitizeReturnTo } from "../ui/return-to";
import {
  deletePasskey,
  listPasskeys,
  renamePasskey,
} from "../verifiers/passkey/manage";
import {
  createRegistrationOptions,
  type RelyingParty,
  verifyRegistration,
} from "../verifiers/passkey/register";

type PasskeysEnv = {
  Bindings: PrincipalsEnv & {
    DB: D1Database;
    PASSKEY_RP_ID?: string;
    PASSKEY_RP_NAME?: string;
    PASSKEY_ORIGINS?: string;
  };
  Variables: {
    principalId: string;
    service: string;
  };
};

const NO_STORE = { "Cache-Control": "no-store" };
const DEFAULT_PASSKEY_NAME = "新しいパスキー";

const resolveRelyingParty = (
  env: PasskeysEnv["Bindings"],
  requestUrl: string,
): RelyingParty => {
  const url = new URL(requestUrl);
  const id = env.PASSKEY_RP_ID?.trim() || url.hostname;
  const name = env.PASSKEY_RP_NAME?.trim() || "Tenkyu";
  const configuredOrigins = env.PASSKEY_ORIGINS?.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
  const origins =
    configuredOrigins && configuredOrigins.length > 0
      ? configuredOrigins
      : [url.origin];
  return { id, name, origins };
};

const findUserName = async (
  db: D1Database,
  principalId: string,
): Promise<string> => {
  const row = await db
    .prepare("SELECT name FROM principal_profiles WHERE sub = ?")
    .bind(principalId)
    .first<{ name: string }>();
  return row?.name ?? principalId;
};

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

// 新しいパスキーの登録画面（HTML）
passkeys.get("/register", async (c) => {
  const returnTo = sanitizeReturnTo(c.req.query("return_to"));
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(PasskeyRegisterPage({ returnTo })));
});

// 新しいパスキーの登録の選択肢（WebAuthn PublicKeyCredentialCreationOptionsJSON）
passkeys.post("/register/options", async (c) => {
  const principalId = c.get("principalId");
  const userName = await findUserName(c.env.DB, principalId);
  const options = await createRegistrationOptions({
    db: c.env.DB,
    rp: resolveRelyingParty(c.env, c.req.url),
    principalId,
    userName,
  });
  return c.json(options, 200, NO_STORE);
});

const readRegistrationBody = async (
  request: Request,
): Promise<{ response: RegistrationResponseJSON; name: string } | null> => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  if (typeof record.response !== "object" || record.response === null) {
    return null;
  }
  const rawName = typeof record.name === "string" ? record.name.trim() : "";
  return {
    response: record.response as RegistrationResponseJSON,
    name: rawName !== "" ? rawName : DEFAULT_PASSKEY_NAME,
  };
};

// 新しいパスキーの登録の検証と保存
passkeys.post("/register/verify", async (c) => {
  const payload = await readRegistrationBody(c.req.raw);
  if (!payload) {
    return c.json({ error: "invalid_response" }, 400, NO_STORE);
  }
  const result = await verifyRegistration({
    db: c.env.DB,
    rp: resolveRelyingParty(c.env, c.req.url),
    principalId: c.get("principalId"),
    response: payload.response,
    name: payload.name,
    service: c.get("service"),
  });
  if (!result.ok) {
    const status = result.reason === "already_registered" ? 409 : 400;
    return c.json({ error: result.reason }, status, NO_STORE);
  }
  return c.json(
    {
      ok: true,
      passkeyId: result.passkeyId,
      credentialId: result.credentialId,
    },
    201,
    NO_STORE,
  );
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
