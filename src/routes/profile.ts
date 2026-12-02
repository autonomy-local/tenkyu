import { Hono } from "hono";
import { SERVICE_HEADER } from "../contract";
import { type PrincipalsEnv, selectPrincipalLedger } from "../principals";
import { readSessionCookie } from "../sessions/cookie";
import { SessionStore } from "../sessions/store";
import { csrfProtection, issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { PROFILE_NAME_MAX_LENGTH, ProfilePage } from "../ui/profile";

type ProfileEnv = {
  Bindings: PrincipalsEnv & {
    DB: D1Database;
  };
  Variables: {
    principalId: string;
    service: string;
  };
};

const NO_STORE = { "Cache-Control": "no-store" };
const nowSeconds = () => Math.floor(Date.now() / 1000);

type ValidateNameResult =
  | { ok: true; name: string }
  | { ok: false; error: string };

const validateProfileName = (raw: string): ValidateNameResult => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, error: "表示名を入れてください。" };
  }
  if ([...trimmed].length > PROFILE_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `表示名は${PROFILE_NAME_MAX_LENGTH}文字以内で入れてください。`,
    };
  }
  return { ok: true, name: trimmed };
};

const readJsonName = async (request: Request): Promise<string | null> => {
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

const findProfileName = async (
  db: D1Database,
  sub: string,
): Promise<string | null> => {
  const row = await db
    .prepare("SELECT name FROM principal_profiles WHERE sub = ?")
    .bind(sub)
    .first<{ name: string }>();
  return row?.name ?? null;
};

const upsertProfileName = async (
  db: D1Database,
  sub: string,
  name: string,
  updatedAt: number,
): Promise<void> => {
  await db
    .prepare(
      "INSERT INTO principal_profiles (sub, name, updated_at) VALUES (?, ?, ?) ON CONFLICT(sub) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
    )
    .bind(sub, name, updatedAt)
    .run();
};

/**
 * ログイン済みの利用者向けの表示名の取得・設定・変更の口（`/auth/profile`）。
 * HTML 画面（GET/POST）と JSON API（Accept: application/json の GET / PUT）を提供する。
 */
export const profile = new Hono<ProfileEnv>();

profile.use("*", async (c, next) => {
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

// 現在の表示名を取得する（HTML フォーム画面、または Accept: application/json で JSON）
profile.get("/", async (c) => {
  const name = await findProfileName(c.env.DB, c.get("principalId"));
  if (c.req.header("Accept")?.includes("application/json")) {
    return c.json({ name }, 200, NO_STORE);
  }
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(
    await renderPage(ProfilePage({ csrfToken, name: name ?? undefined })),
  );
});

// HTML フォームからの表示名の設定・変更（CSRF 保護つき）
profile.post("/", csrfProtection(), async (c) => {
  const form = await c.req.parseBody();
  const rawName = typeof form.name === "string" ? form.name : "";
  const validated = validateProfileName(rawName);
  if (!validated.ok) {
    const csrfToken = issueCsrfToken(c);
    c.header("Cache-Control", "no-store");
    return c.html(
      await renderPage(
        ProfilePage({
          csrfToken,
          error: validated.error,
          name: rawName.trim() || undefined,
        }),
      ),
      400,
    );
  }

  await upsertProfileName(
    c.env.DB,
    c.get("principalId"),
    validated.name,
    nowSeconds(),
  );
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(
    await renderPage(
      ProfilePage({ csrfToken, name: validated.name, saved: true }),
    ),
  );
});

// JSON API による表示名の設定・変更
profile.put("/", async (c) => {
  const rawName = await readJsonName(c.req.raw);
  if (rawName === null) {
    return c.json({ error: "invalid_request" }, 400, NO_STORE);
  }
  const validated = validateProfileName(rawName);
  if (!validated.ok) {
    return c.json({ error: "invalid_name" }, 400, NO_STORE);
  }
  await upsertProfileName(
    c.env.DB,
    c.get("principalId"),
    validated.name,
    nowSeconds(),
  );
  return c.json({ ok: true, name: validated.name }, 200, NO_STORE);
});
