import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { SERVICE_HEADER } from "../contract";
import { CSP_HEADER, getAuthCsp } from "../csp";
import { recordEvent } from "../events/record";
import { findPrincipalId } from "../identities";
import { type MailEnv, selectMailSender } from "../mail";
import type { MailSender } from "../mail/types";
import {
  consumePendingLogin,
  createPendingLogin,
  PENDING_LOGIN_FIELD_NAME,
  readPendingLogin,
} from "../pending-logins";
import { type PrincipalsEnv, selectPrincipalLedger } from "../principals";
import type { PrincipalLedger } from "../principals/types";
import { useRecoveryCode } from "../recovery";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  readSessionCookie,
} from "../sessions/cookie";
import { SessionStore } from "../sessions/store";
import { CodePage } from "../ui/code";
import { CSRF_COOKIE_NAME, csrfProtection, issueCsrfToken } from "../ui/csrf";
import { renderPage } from "../ui/layout";
import { LoginPage, RETURN_TO_FIELD_NAME } from "../ui/login";
import { LoggedOutPage, LogoutPage } from "../ui/logout";
import { RecoverPage, RecoverSuccessPage } from "../ui/recover";
import { sanitizeReturnTo } from "../ui/return-to";
import { CODE_DIGITS } from "../verifiers/email-code/code";
import {
  CODE_TTL_SECONDS,
  hashDestination,
  issueCode,
} from "../verifiers/email-code/issue";
import { verifyAndResolvePrincipalByHash } from "../verifiers/email-code/principal";
import { FirebaseKeys } from "../verifiers/firebase/keys";
import {
  type FirebaseVerifyOptions,
  verifyFirebaseIdToken,
} from "../verifiers/firebase/verify";
import { profile } from "./profile";

type AuthEnv = {
  Bindings: MailEnv &
    PrincipalsEnv & {
      DB: D1Database;
      /** 宛先とコードの鍵つきハッシュの鍵（Workers の秘密の値。src/verifiers/email-code/issue.ts） */
      EMAIL_HASH_KEY?: string;
      /** Firebase の ID トークンでのログインを受け付けるか（"true" のときだけ有効） */
      FIREBASE_ENABLED?: string;
      /** Firebase のプロジェクト ID。ID トークンの aud / iss の照合に使う */
      FIREBASE_PROJECT_ID?: string;
      /** 確認コード発行（POST /auth/login）の同一 IP からのレートリミット（#258） */
      LOGIN_IP_RATE_LIMITER?: RateLimit;
    };
  Variables: {
    /** 送信の中身。前で入れてあればそれを使い、なければ設定の `MAILER` から選ぶ（テストで差し替える口） */
    mail?: MailSender;
    /** 主体の台帳。前で入れてあればそれを使い、なければ設定の `PRINCIPALS_BACKEND` から選ぶ（テストで差し替える口） */
    ledger?: PrincipalLedger;
    /** Firebase の公開鍵の引き当て（テストで差し替える口） */
    firebaseKeys?: FirebaseVerifyOptions["keys"];
  };
};

/** ログインの画面の道（`/auth/*`）。 */
export const auth = new Hono<AuthEnv>();

auth.use("*", async (c, next) => {
  await next();
  if (c.res.headers.get("Content-Type")?.includes("text/html")) {
    c.res.headers.set(CSP_HEADER, await getAuthCsp());
  }
});

/** メールアドレスとして受け付ける形。中身の正しさはコードが届くかで確かめるので、ここでは形だけを見る */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;

/** 確認コードとして受け付ける形。形が違うときは、入力の回数を数えずに断る */
const CODE_PATTERN = new RegExp(`^[0-9]{${CODE_DIGITS}}$`);

/**
 * セッションの絶対の有効期限（秒）。7日（PR #224 のレビューで決めた）。
 * 無操作での失効と同時の上限は、台帳から受けた数字で別に守る（今-12a、今-12b）。
 */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);

const requireHashKey = (key: string | undefined): string => {
  if (!key) throw new Error("EMAIL_HASH_KEY が空です");
  return key;
};

const requireFirebaseProjectId = (projectId: string | undefined): string => {
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID が空です");
  return projectId;
};

const defaultFirebaseKeys = new FirebaseKeys();
const NO_STORE = { "Cache-Control": "no-store" };

// メールアドレスの入力の画面。`?return_to=` の戻り先は、検証してから隠し項目に入れて引き継ぐ。`?email=` があれば初期値に入れる
auth.get("/login", async (c) => {
  const csrfToken = issueCsrfToken(c);
  const returnTo = sanitizeReturnTo(c.req.query(RETURN_TO_FIELD_NAME));
  const rawEmail = c.req.query("email")?.trim() ?? "";
  const email =
    rawEmail !== "" && rawEmail.length <= EMAIL_MAX_LENGTH
      ? rawEmail
      : undefined;
  // CSRF のトークンを入れた画面なので、途中のキャッシュに残さない
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LoginPage({ csrfToken, email, returnTo })));
});

// メールアドレスを受け、確認コードを発行して、コードの入力の画面に送る
auth.post("/login", csrfProtection(), async (c) => {
  const form = await c.req.parseBody();
  const email = typeof form.email === "string" ? form.email.trim() : "";
  const returnToField = form[RETURN_TO_FIELD_NAME];
  const returnTo = sanitizeReturnTo(
    typeof returnToField === "string" ? returnToField : null,
  );

  // 断ったときは、入力の画面を文言つきで返し直す（トークンも作り直す）
  const retry = async (
    error: string,
    status: 400 | 429 | 503,
    value = email,
  ) => {
    const csrfToken = issueCsrfToken(c);
    c.header("Cache-Control", "no-store");
    return c.html(
      await renderPage(LoginPage({ csrfToken, error, email: value, returnTo })),
      status,
    );
  };

  if (
    email === "" ||
    email.length > EMAIL_MAX_LENGTH ||
    !EMAIL_PATTERN.test(email)
  ) {
    return retry("メールアドレスの形が正しくありません。", 400);
  }

  const hashKey = requireHashKey(c.env.EMAIL_HASH_KEY);

  const clientIp = c.req.header("cf-connecting-ip")?.trim();
  if (clientIp && c.env.LOGIN_IP_RATE_LIMITER) {
    const { success } = await c.env.LOGIN_IP_RATE_LIMITER.limit({
      key: `login:${clientIp}`,
    });
    if (!success) {
      return retry(
        "確認のコードを続けて送ることはできません。しばらく待ってからもう一度お試しください。",
        429,
      );
    }
  }

  const result = await issueCode(email, {
    db: c.env.DB,
    mail: c.get("mail") ?? selectMailSender(c.env),
    hashKey,
  });
  if (!result.ok) {
    return result.reason === "rate_limited"
      ? retry(
          "確認のコードを続けて送ることはできません。届いたメールのコードを使うか、しばらく待ってからもう一度お試しください。",
          429,
        )
      : retry(
          "確認のコードを送れませんでした。しばらく待ってからもう一度お試しください。",
          503,
        );
  }
  // どの宛先のコードかと戻り先はサーバー側（pending_logins）に置き、その ID だけを本文で返す
  const pending = await createPendingLogin(c.env.DB, {
    destinationHash: await hashDestination(email, hashKey),
    returnTo,
    // 送信にかかった時間の分だけ長く残らないよう、コードの発行の時刻から数える
    now: result.expiresAt - CODE_TTL_SECONDS,
    ttlSeconds: CODE_TTL_SECONDS,
  });
  const csrfToken = getCookie(c, CSRF_COOKIE_NAME) ?? "";
  c.header("Cache-Control", "no-store");
  return c.html(
    await renderPage(CodePage({ csrfToken, pendingLoginId: pending.id })),
  );
});

// 確認コードの入力の画面
auth.get("/code", async (c) => {
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(CodePage({ csrfToken })));
});

/** コードを確かめられなかったときの文言 */
const CODE_RETRY_MESSAGES = {
  format: `確認のコードは${CODE_DIGITS}けたの数字で入れてください。`,
  mismatch:
    "確認のコードが違います。メールに書かれたコードをもう一度お確かめください。",
  restart:
    "このコードは使えなくなりました（期限切れ、使用済み、または新しいコードを送ったため）。メールアドレスを入れ直して、新しいコードを受け取ってください。",
  too_many_attempts:
    "コードを続けて間違えたため、このコードは使えなくなりました。メールアドレスを入れ直して、新しいコードを受け取ってください。",
  no_pending:
    "ログインの途中の情報が見つかりません（時間が経ったか、別のブラウザで開いたため）。メールアドレスを入れ直してください。",
  identity_disabled:
    "このメールアドレスでは、今はログインできません。お問い合わせの窓口にご連絡ください。",
  unavailable:
    "今はログインを続けられませんでした。しばらく待ってから、メールアドレスを入れ直して新しいコードを受け取ってください。",
} as const;

// CSRF とコードを確かめ、主体を引き当て、セッションを作ってクッキーを付け、戻り先に送る
auth.post("/code", csrfProtection(), async (c) => {
  // セッションはサービスごと。要求元のサービスがわからないと作れない（docs/contract.md の 1.3）
  const service = c.req.header(SERVICE_HEADER);
  if (!service) return c.text("Bad Request", 400);

  const hashKey = requireHashKey(c.env.EMAIL_HASH_KEY);
  const now = nowSeconds();
  const form = await c.req.parseBody();
  const pendingLoginId =
    typeof form[PENDING_LOGIN_FIELD_NAME] === "string"
      ? form[PENDING_LOGIN_FIELD_NAME].trim()
      : "";

  // 断ったときは、コードの入力の画面を文言つきで返し直す（トークンも作り直す）。
  // 続けられない理由なら、途中の状態も使用済みにして進めないようにする。
  // hidePending は、画面から ID を外すだけで途中の状態には触らない
  const retry = async (
    error: string,
    status: 400 | 403 | 503,
    options: { clearPending?: boolean; hidePending?: boolean } = {},
  ) => {
    if (options.clearPending && pendingLoginId !== "") {
      await consumePendingLogin(c.env.DB, pendingLoginId, now);
    }
    const csrfToken = issueCsrfToken(c);
    c.header("Cache-Control", "no-store");
    return c.html(
      await renderPage(
        CodePage({
          csrfToken,
          error,
          pendingLoginId:
            options.clearPending || options.hidePending
              ? undefined
              : pendingLoginId,
        }),
      ),
      status,
    );
  };

  const pending = await readPendingLogin(c.env.DB, pendingLoginId, now);
  if (!pending) {
    return retry(CODE_RETRY_MESSAGES.no_pending, 400, { clearPending: true });
  }

  const code = typeof form.code === "string" ? form.code.trim() : "";
  if (!CODE_PATTERN.test(code)) return retry(CODE_RETRY_MESSAGES.format, 400);

  const ledger = c.get("ledger") ?? selectPrincipalLedger(c.env);
  const result = await verifyAndResolvePrincipalByHash(
    pending.destinationHash,
    code,
    {
      db: c.env.DB,
      hashKey,
      ledger,
      service,
      now: () => now,
    },
  );
  if (!result.ok) {
    switch (result.reason) {
      case "mismatch":
        return retry(CODE_RETRY_MESSAGES.mismatch, 400);
      case "too_many_attempts":
        return retry(CODE_RETRY_MESSAGES.too_many_attempts, 400, {
          clearPending: true,
        });
      case "identity_disabled":
        return retry(CODE_RETRY_MESSAGES.identity_disabled, 403, {
          clearPending: true,
        });
      case "consumed":
        // 同じ ID で同時に送られ、先にコードを使った要求がある。
        // 先の要求がログインを終えられるよう、途中の状態は使用済みにしない
        return retry(CODE_RETRY_MESSAGES.restart, 400, { hidePending: true });
      case "ledger_error":
        // コードは照合の時点で使用済みになっているので、同じコードでは続けられない
        return retry(CODE_RETRY_MESSAGES.unavailable, 503, {
          clearPending: true,
        });
      default:
        // not_found、expired、superseded
        return retry(CODE_RETRY_MESSAGES.restart, 400, { clearPending: true });
    }
  }

  // 途中の状態は一度きり。ここで使用済みにする（同時に同じ ID で来ても1回だけ通す）
  const consumed = await consumePendingLogin(c.env.DB, pending.id, now);
  if (!consumed) {
    return retry(CODE_RETRY_MESSAGES.no_pending, 400, { clearPending: true });
  }

  // コードはもう使用済みなので、ここで失敗したら入れ直しに向ける
  let session: Awaited<ReturnType<SessionStore["create"]>>;
  try {
    session = await new SessionStore(c.env.DB, {
      now: () => now,
      ledger,
    }).create({
      sub: result.principalId,
      service,
      amr: "email_code",
      assurance: "email",
      authTime: now,
      ttlSeconds: SESSION_TTL_SECONDS,
    });
  } catch {
    return retry(CODE_RETRY_MESSAGES.unavailable, 503, { clearPending: true });
  }

  c.header(
    "Set-Cookie",
    buildSessionCookie(session.token, { maxAgeSeconds: SESSION_TTL_SECONDS }),
    { append: true },
  );
  c.header("Cache-Control", "no-store");
  // 戻り先は、D1 から読んだ値でも、送る前にもう一度検証する
  return c.redirect(sanitizeReturnTo(pending.returnTo), 303);
});

// ログアウトの確認の画面。GET では何も変えない（リンクの先読みなどで切れないように）
auth.get("/logout", async (c) => {
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LogoutPage({ csrfToken })));
});

// CSRF を確かめてから、この端末のセッションを失効させ、クッキーを消す。
// ほかの端末のセッションには触れない（Issue #111 の「やらないこと」）
auth.post("/logout", csrfProtection(), async (c) => {
  // 要求元のサービスがわからないと失効させられない（docs/contract.md の 1.3 で必須）。
  // 失効させずに「ログアウトしました」と見せないよう、クッキーも消さずに断る
  const service = c.req.header(SERVICE_HEADER);
  if (!service) return c.text("Bad Request", 400);
  const token = readSessionCookie(c.req.raw);
  if (token) {
    await new SessionStore(c.env.DB).logout(token, service);
  }
  // 失効させる行がなくても（期限切れ・別のサービス・クッキーなし）、クッキーは消す
  c.header("Set-Cookie", buildClearSessionCookie(), { append: true });
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(LoggedOutPage()));
});

const readIdToken = async (request: Request): Promise<string | null> => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;
  const { idToken } = body as Record<string, unknown>;
  if (typeof idToken !== "string" || idToken === "") return null;
  return idToken;
};

const recordFirebaseLoginFailure = async (
  db: D1Database,
  service: string,
  occurredAt: number,
) => {
  try {
    await recordEvent(db, {
      type: "login",
      service,
      method: "firebase",
      result: "failure",
      occurredAt,
    });
  } catch {
    // 元の失敗の応答を隠さない
  }
};

// Firebase の ID トークンを検証し、identities（provider='firebase'）から主体を引いてセッションを作る。
// FIREBASE_ENABLED が "true" でないときは、この手段を断る（今-16c）
auth.post("/firebase", async (c) => {
  if (c.env.FIREBASE_ENABLED !== "true") {
    return c.json({ error: "firebase_disabled" }, 403, NO_STORE);
  }
  const service = c.req.header(SERVICE_HEADER);
  if (!service) return c.text("Bad Request", 400);

  const idToken = await readIdToken(c.req.raw);
  if (!idToken) return c.json({ error: "invalid_request" }, 400, NO_STORE);

  const projectId = requireFirebaseProjectId(c.env.FIREBASE_PROJECT_ID);
  const now = nowSeconds();
  const verified = await verifyFirebaseIdToken(idToken, {
    projectId,
    keys: c.get("firebaseKeys") ?? defaultFirebaseKeys,
    now: () => now * 1000,
  });
  if (!verified.ok) {
    await recordFirebaseLoginFailure(c.env.DB, service, now);
    const status = verified.reason === "keys_unavailable" ? 503 : 401;
    return c.json({ error: verified.reason }, status, NO_STORE);
  }

  const principalId = await findPrincipalId(c.env.DB, "firebase", verified.uid);
  if (principalId === null) {
    await recordFirebaseLoginFailure(c.env.DB, service, now);
    return c.json({ error: "identity_disabled" }, 403, NO_STORE);
  }

  let session: Awaited<ReturnType<SessionStore["create"]>>;
  try {
    session = await new SessionStore(c.env.DB, {
      now: () => now,
      ledger: c.get("ledger") ?? selectPrincipalLedger(c.env),
    }).create({
      sub: principalId,
      service,
      amr: "firebase",
      assurance: "email",
      authTime: now,
      ttlSeconds: SESSION_TTL_SECONDS,
    });
  } catch {
    return c.json({ error: "unavailable" }, 503, NO_STORE);
  }

  c.header(
    "Set-Cookie",
    buildSessionCookie(session.token, { maxAgeSeconds: SESSION_TTL_SECONDS }),
    { append: true },
  );
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true }, 200);
});

// 対面での本人確認に基づく回復コードと新しいメールアドレスのひもづけ
auth.get("/recover", async (c) => {
  const csrfToken = issueCsrfToken(c);
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(RecoverPage({ csrfToken })));
});

auth.post("/recover", csrfProtection(), async (c) => {
  const form = await c.req.parseBody();
  const code = typeof form.code === "string" ? form.code.trim() : "";
  const email = typeof form.email === "string" ? form.email.trim() : "";

  const retry = async (error: string, status: 400) => {
    const csrfToken = issueCsrfToken(c);
    c.header("Cache-Control", "no-store");
    return c.html(
      await renderPage(RecoverPage({ csrfToken, error, email })),
      status,
    );
  };

  if (code === "") {
    return retry("回復コードを入れてください。", 400);
  }
  if (
    email === "" ||
    email.length > EMAIL_MAX_LENGTH ||
    !EMAIL_PATTERN.test(email)
  ) {
    return retry("メールアドレスの形が正しくありません。", 400);
  }

  const hashKey = requireHashKey(c.env.EMAIL_HASH_KEY);
  const service = c.req.header(SERVICE_HEADER) ?? "auth";
  const result = await useRecoveryCode(c.env.DB, {
    code,
    newEmail: email,
    hashKey,
    service,
    now: nowSeconds,
  });

  if (!result.ok) {
    const message =
      result.reason === "email_already_in_use"
        ? "このメールアドレスは別のアカウントで既に使われています。別のメールアドレスをお試しください。"
        : "回復コードが正しくないか、期限切れまたは使用済みです。担当者にお問い合わせください。";
    return retry(message, 400);
  }

  c.header("Set-Cookie", buildClearSessionCookie(), { append: true });
  c.header("Cache-Control", "no-store");
  return c.html(await renderPage(RecoverSuccessPage()));
});

// ログイン済みの利用者向けの表示名の取得・設定・変更
auth.route("/profile", profile);
