import { beforeAll, describe, expect, it } from "vitest";
import type { KeyStore } from "../src/keys/keystore";
import { SecretKeyStore } from "../src/keys/secret-keystore";

let privateJwkJson: string;
let p256JwkJson: string;

const generatePrivateJwk = async (kid: string) => {
  const pair = (await crypto.subtle.generateKey(
    { name: "ML-DSA-87" } as unknown as EcKeyGenParams,
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey,
  )) as JsonWebKey;
  return JSON.stringify({ ...jwk, kid });
};

const generateP256Jwk = async (kid: string) => {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey,
  )) as JsonWebKey;
  return JSON.stringify({ ...jwk, kid });
};

beforeAll(async () => {
  privateJwkJson = await generatePrivateJwk("2026-12-v1");
  p256JwkJson = await generateP256Jwk("legacy-p256");
});

const verifyWith = async (
  store: KeyStore,
  data: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
) => {
  const { kty, alg, pub } = await store.publicKey();
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty, alg, pub } as unknown as JsonWebKey,
    { name: "ML-DSA-87" } as unknown as AlgorithmIdentifier,
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ML-DSA-87" } as unknown as AlgorithmIdentifier,
    key,
    signature,
    data,
  );
};

describe("SecretKeyStore", () => {
  it('SIGNING_KEY_JWK に ML-DSA-87 の秘密鍵の JWK を入れたとき、システムは ML-DSA-87 で署名し、publicKey() は kty: "AKP"、alg: "ML-DSA-87" の JWK を返す', async () => {
    const store: KeyStore = SecretKeyStore.fromEnv({
      SIGNING_KEY_JWK: privateJwkJson,
    });
    const data = new TextEncoder().encode("header.payload");
    const signature = await store.sign(data);
    expect(signature.byteLength).toBe(4627);
    expect(await verifyWith(store, data, signature)).toBe(true);

    const publicKey = await store.publicKey();
    expect(publicKey.kty).toBe("AKP");
    expect(publicKey.alg).toBe("ML-DSA-87");
    expect(publicKey.kid).toBe("2026-12-v1");
    expect(publicKey.use).toBe("sig");
    expect(typeof publicKey.pub).toBe("string");
    expect(await store.keyVersion()).toBe("2026-12-v1");
    expect(store.algorithm).toBe("ML-DSA-87");
  });

  it("別のデータでは検証が通らない", async () => {
    const store = new SecretKeyStore(privateJwkJson);
    const signature = await store.sign(new TextEncoder().encode("a"));
    expect(
      await verifyWith(store, new TextEncoder().encode("b"), signature),
    ).toBe(false);
  });

  it("publicKey()・publicKeys() の返り値に、秘密の部分（ML-DSA の priv、P-256 の d）が含まれない", async () => {
    const store = new SecretKeyStore(
      await generatePrivateJwk("v2"),
      await generatePrivateJwk("v1"),
    );
    const publicKey = await store.publicKey();
    expect(publicKey).not.toHaveProperty("priv");
    expect(publicKey).not.toHaveProperty("d");

    const keys = await store.publicKeys();
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).not.toHaveProperty("priv");
      expect(key).not.toHaveProperty("d");
    }
  });

  it("読めない秘密の値は、中身をエラーに含めずに失敗する", () => {
    expect(() => new SecretKeyStore("not-json-secret")).toThrow(
      /^(?!.*not-json-secret)/,
    );
    expect(
      () =>
        new SecretKeyStore(JSON.stringify({ kty: "AKP", alg: "ML-DSA-87" })),
    ).toThrow();
  });

  it("SIGNING_KEY_JWK か SIGNING_KEY_JWK_PREVIOUS に P-256 など ML-DSA-87 以外の JWK が入っている場合は、システムは値の中身をエラーに含めずに起動を失敗にする", () => {
    const p256Parsed = JSON.parse(p256JwkJson) as { d: string; x: string };
    expect(() =>
      SecretKeyStore.fromEnv({ SIGNING_KEY_JWK: p256JwkJson }),
    ).toThrow(
      new RegExp(`^(?!.*(${p256Parsed.d}|${p256Parsed.x}|legacy-p256))`),
    );

    expect(() =>
      SecretKeyStore.fromEnv({
        SIGNING_KEY_JWK: privateJwkJson,
        SIGNING_KEY_JWK_PREVIOUS: p256JwkJson,
      }),
    ).toThrow(
      new RegExp(`^(?!.*(${p256Parsed.d}|${p256Parsed.x}|legacy-p256))`),
    );
  });
});

describe("SecretKeyStore（鍵の版の併存）", () => {
  const data = new TextEncoder().encode("header.payload");

  it("今の版と前の版がどちらも ML-DSA-87 の間、システムは両方の版の署名を検証でき、publicKeys() に両方を返す", async () => {
    const oldJwk = await generatePrivateJwk("v1");
    const newJwk = await generatePrivateJwk("v2");
    const oldStore = new SecretKeyStore(oldJwk);
    const oldSignature = await oldStore.sign(data);

    // 入れ替え後：今の版は v2、前の版は v1
    const store = SecretKeyStore.fromEnv({
      SIGNING_KEY_JWK: newJwk,
      SIGNING_KEY_JWK_PREVIOUS: oldJwk,
    });
    const newSignature = await store.sign(data);

    expect(await store.keyVersion()).toBe("v2");
    expect(await store.verify(data, newSignature, "v2")).toBe(true);
    expect(await store.verify(data, oldSignature, "v1")).toBe(true);
    expect((await store.publicKeys()).map((k) => k.kid)).toEqual(["v2", "v1"]);
  });

  it("知らない版の署名は失敗する", async () => {
    const store = new SecretKeyStore(await generatePrivateJwk("v2"));
    const signature = await store.sign(data);
    expect(await store.verify(data, signature, "v9")).toBe(false);
  });

  it("版を取り違えた署名は失敗する", async () => {
    const oldJwk = await generatePrivateJwk("v1");
    const store = new SecretKeyStore(await generatePrivateJwk("v2"), oldJwk);
    const signature = await store.sign(data);
    expect(await store.verify(data, signature, "v1")).toBe(false);
  });

  it("2つの版の kid が同じなら失敗する", async () => {
    const jwk = await generatePrivateJwk("v1");
    expect(() => new SecretKeyStore(jwk, jwk)).toThrow(/kid/);
  });

  it("前の版がないときは今の版だけを持つ", async () => {
    const store = SecretKeyStore.fromEnv({
      SIGNING_KEY_JWK: await generatePrivateJwk("v1"),
    });
    expect((await store.publicKeys()).map((k) => k.kid)).toEqual(["v1"]);
  });
});
