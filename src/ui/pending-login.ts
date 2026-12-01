import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

/**
 * ログインの途中（コードを送ってから、コードを入れるまで）の情報を入れるクッキーの名前。
 * `POST /auth/code` は、どの宛先のコードを確かめるかを、このクッキーから知る。
 */
export const PENDING_LOGIN_COOKIE_NAME = "__Host-tenkyu_login";

/** 鍵を導くときの用途の名前。宛先のハッシュと同じ秘密の値から、別の用途の鍵を作る */
const KEY_INFO = "tenkyu/pending-login/v1";
const IV_BYTES = 12;

/**
 * クッキーに入れる戻り先の長さの上限（文字数）。sanitizeReturnTo の値は ASCII なので、バイト数と同じ。
 * メールアドレス（254 まで）と合わせて暗号化・Base64URL にしても、ブラウザのクッキーの上限（4096 バイト）に収まるようにする。
 * 超える戻り先は `/` に置き換える
 */
export const MAX_RETURN_TO_LENGTH = 2048;

export type PendingLogin = {
  /** コードを送った宛先（メールアドレス） */
  email: string;
  /** ログインのあとの戻り先（sanitizeReturnTo を通した値） */
  returnTo: string;
};

type Payload = { e: string; r: string; x: number };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const fromBase64Url = (value: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
};

/** 秘密の値から、HKDF で AES-GCM の鍵を導く */
const deriveKey = async (secret: string): Promise<CryptoKey> => {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(KEY_INFO),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
};

/**
 * 途中の情報を暗号化して、クッキーに入れる値にする。
 * クッキーはサービスのドメインに付き、サービスの Worker を通るので、メールアドレスを平文で置かない（ADR 0017）。
 */
export const sealPendingLogin = async (
  pending: PendingLogin,
  secret: string,
  expiresAt: number,
): Promise<string> => {
  const payload: Payload = {
    e: pending.email,
    r: pending.returnTo,
    x: expiresAt,
  };
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await deriveKey(secret),
      encoder.encode(JSON.stringify(payload)),
    ),
  );
  const joined = new Uint8Array(IV_BYTES + sealed.byteLength);
  joined.set(iv);
  joined.set(sealed, IV_BYTES);
  return toBase64Url(joined);
};

/** クッキーの値を開く。ない・壊れている・書き換えられている・期限を過ぎているときは null */
export const openPendingLogin = async (
  value: string | undefined,
  secret: string,
  now: number,
): Promise<PendingLogin | null> => {
  if (!value) return null;
  const bytes = fromBase64Url(value);
  if (!bytes || bytes.byteLength <= IV_BYTES) return null;
  let payload: unknown;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, IV_BYTES) },
      await deriveKey(secret),
      bytes.slice(IV_BYTES),
    );
    payload = JSON.parse(decoder.decode(plain));
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  const { e, r, x } = payload as Partial<Payload>;
  if (typeof e !== "string" || typeof r !== "string" || typeof x !== "number")
    return null;
  if (x <= now) return null;
  return { email: e, returnTo: r };
};

/** 途中の情報をクッキーに入れる。期限はコードの有効期限にそろえる */
export const setPendingLoginCookie = async (
  c: Context,
  pending: PendingLogin,
  secret: string,
  options: { now: number; ttlSeconds: number },
): Promise<void> => {
  const returnTo =
    pending.returnTo.length > MAX_RETURN_TO_LENGTH ? "/" : pending.returnTo;
  const value = await sealPendingLogin(
    { ...pending, returnTo },
    secret,
    options.now + options.ttlSeconds,
  );
  setCookie(c, PENDING_LOGIN_COOKIE_NAME, value, {
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    maxAge: options.ttlSeconds,
  });
};

/** 要求のクッキーから途中の情報を読む */
export const readPendingLoginCookie = (
  c: Context,
  secret: string,
  now: number,
): Promise<PendingLogin | null> =>
  openPendingLogin(getCookie(c, PENDING_LOGIN_COOKIE_NAME), secret, now);

/** 途中の情報のクッキーを消す */
export const clearPendingLoginCookie = (c: Context): void => {
  deleteCookie(c, PENDING_LOGIN_COOKIE_NAME, {
    path: "/",
    secure: true,
  });
};
