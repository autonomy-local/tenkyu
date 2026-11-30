/**
 * テスト用の仮の認証器。ES256 の鍵を Web Crypto で作り、
 * navigator.credentials.create() が返す形（attestation は none）の応答を組み立てる。
 */
import type { RegistrationResponseJSON } from "@simplewebauthn/server";

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

// ── 必要な分だけの CBOR の書き出し（整数・バイト列・文字列・マップ） ──
type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

const head = (major: number, value: number): Uint8Array => {
  if (value < 24) return Uint8Array.of((major << 5) | value);
  if (value < 0x100) return Uint8Array.of((major << 5) | 24, value);
  return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff);
};

const cbor = (value: Cbor): Uint8Array => {
  if (typeof value === "number")
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concat(head(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  const entries = [...value].flatMap(([k, v]) => [cbor(k), cbor(v)]);
  return concat(head(5, value.size), ...entries);
};

export type FakeAuthenticatorResponseOptions = {
  /** 登録の選択肢の challenge（base64url） */
  challenge: string;
  /** clientDataJSON に入れるオリジン */
  origin: string;
  /** authenticatorData の rpIdHash の元にする RP ID */
  rpId: string;
  /** 利用者を確かめた（UV）か。既定は true */
  userVerified?: boolean;
};

export type FakeAuthenticator = {
  credentialId: string;
  register(
    options: FakeAuthenticatorResponseOptions,
  ): Promise<RegistrationResponseJSON>;
};

/** 鍵を1つ持つ仮の認証器を作る。 */
export const createFakeAuthenticator = async (): Promise<FakeAuthenticator> => {
  const keyPair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const raw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer,
  );
  // COSE_Key（EC2、ES256、P-256）
  const coseKey = cbor(
    new Map<number, Cbor>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, raw.slice(1, 33)],
      [-3, raw.slice(33, 65)],
    ]),
  );
  const rawId = crypto.getRandomValues(new Uint8Array(16));
  const credentialId = toBase64Url(rawId);

  return {
    credentialId,
    async register({ challenge, origin, rpId, userVerified = true }) {
      const clientDataJSON = new TextEncoder().encode(
        JSON.stringify({
          type: "webauthn.create",
          challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const rpIdHash = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)),
      );
      // UP（0x01）、AT（0x40）、UV（0x04）
      const flags = 0x01 | 0x40 | (userVerified ? 0x04 : 0);
      const authData = concat(
        rpIdHash,
        Uint8Array.of(flags),
        new Uint8Array(4), // signCount = 0
        new Uint8Array(16), // AAGUID
        Uint8Array.of(rawId.length >> 8, rawId.length & 0xff),
        rawId,
        coseKey,
      );
      const attestationObject = cbor(
        new Map<string, Cbor>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: toBase64Url(clientDataJSON),
          attestationObject: toBase64Url(attestationObject),
          transports: ["internal"],
        },
        clientExtensionResults: {},
      };
    },
  };
};
