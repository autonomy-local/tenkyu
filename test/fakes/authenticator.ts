/**
 * テスト用の仮の認証器。ES256 の鍵を Web Crypto で作り、
 * navigator.credentials.create() と navigator.credentials.get() が返す形の応答を組み立てる。
 */
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";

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

export type FakeAuthenticatorAuthenticateOptions =
  FakeAuthenticatorResponseOptions & {
    /** 署名の回数（既定は呼ぶたびに 1 ずつ増える） */
    signCount?: number;
    /** 応答に名乗る資格情報の ID（既定は自分自身の credentialId） */
    credentialId?: string;
    /** 応答に入れる userHandle */
    userHandle?: string;
  };

export type FakeAuthenticator = {
  credentialId: string;
  register(
    options: FakeAuthenticatorResponseOptions,
  ): Promise<RegistrationResponseJSON>;
  authenticate(
    options: FakeAuthenticatorAuthenticateOptions,
  ): Promise<AuthenticationResponseJSON>;
};

const derInt = (bytes: Uint8Array): Uint8Array => {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const trimmed = bytes.slice(start);
  const needsZero = (trimmed[0] & 0x80) !== 0;
  return concat(
    Uint8Array.of(0x02, trimmed.length + (needsZero ? 1 : 0)),
    needsZero ? Uint8Array.of(0x00) : new Uint8Array(0),
    trimmed,
  );
};

const p1363ToDer = (sig: Uint8Array): Uint8Array => {
  const half = sig.length / 2;
  const r = derInt(sig.slice(0, half));
  const s = derInt(sig.slice(half));
  return concat(Uint8Array.of(0x30, r.length + s.length), r, s);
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
  let counter = 0;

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
    async authenticate({
      challenge,
      origin,
      rpId,
      userVerified = true,
      signCount,
      credentialId: claimedId = credentialId,
      userHandle,
    }) {
      const nextCount = signCount ?? ++counter;
      const clientDataJSON = new TextEncoder().encode(
        JSON.stringify({
          type: "webauthn.get",
          challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const rpIdHash = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)),
      );
      // UP（0x01）、UV（0x04）
      const flags = 0x01 | (userVerified ? 0x04 : 0);
      const countBytes = Uint8Array.of(
        (nextCount >>> 24) & 0xff,
        (nextCount >>> 16) & 0xff,
        (nextCount >>> 8) & 0xff,
        nextCount & 0xff,
      );
      const authData = concat(rpIdHash, Uint8Array.of(flags), countBytes);
      const clientDataHash = new Uint8Array(
        await crypto.subtle.digest("SHA-256", clientDataJSON),
      );
      const rawSignature = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          keyPair.privateKey,
          concat(authData, clientDataHash),
        ),
      );
      const signature = p1363ToDer(rawSignature);
      return {
        id: claimedId,
        rawId: claimedId,
        type: "public-key",
        response: {
          clientDataJSON: toBase64Url(clientDataJSON),
          authenticatorData: toBase64Url(authData),
          signature: toBase64Url(signature),
          ...(userHandle !== undefined
            ? { userHandle: toBase64Url(new TextEncoder().encode(userHandle)) }
            : {}),
        },
        clientExtensionResults: {},
      };
    },
  };
};
