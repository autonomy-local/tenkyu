import { describe, expect, it } from "vitest";
import {
  generateSessionId,
  hashSessionId,
  legacyHashSessionId,
  SESSION_ID_BYTES,
  sessionIdLookupHashes,
} from "../src/sessions/token";

const decodeBase64Url = (value: string): Uint8Array => {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

describe("generateSessionId", () => {
  it("32バイト以上の長さの ID を作る", () => {
    expect(SESSION_ID_BYTES).toBeGreaterThanOrEqual(32);
    const id = generateSessionId();
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeBase64Url(id).length).toBe(SESSION_ID_BYTES);
  });

  it("1000回作って重ならない", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) ids.add(generateSessionId());
    expect(ids.size).toBe(1000);
  });
});

describe("hashSessionId", () => {
  it("同じ ID のハッシュは同じで、ID そのものとは違う", async () => {
    const id = generateSessionId();
    const first = await hashSessionId(id);
    const second = await hashSessionId(id);
    expect(first).toBe(second);
    expect(first).not.toBe(id);
    expect(first).toMatch(/^[0-9a-f]{96}$/);
  });

  it("SHA-384 のハッシュ（16進）を返す（#330）", async () => {
    // FIPS 180-2 の "abc" の例
    expect(await hashSessionId("abc")).toBe(
      "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    );
  });

  it("違う ID のハッシュは違う", async () => {
    expect(await hashSessionId(generateSessionId())).not.toBe(
      await hashSessionId(generateSessionId()),
    );
  });
});

describe("legacyHashSessionId と sessionIdLookupHashes（#330 の移行）", () => {
  it("替える前の SHA-256 のハッシュ（16進）を返す", async () => {
    expect(await legacyHashSessionId("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("引き当てには SHA-384、SHA-256 の順で両方を使う", async () => {
    const id = generateSessionId();
    expect(await sessionIdLookupHashes(id)).toEqual([
      await hashSessionId(id),
      await legacyHashSessionId(id),
    ]);
  });
});
