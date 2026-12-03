/**
 * 署名の鍵の差し込み口（KeyStore）。中身を Workers の秘密の値から HSM などに替えられるように、
 * 鍵の置き場所に固有の項目は持たない。
 */

/** 署名の方式。今は ML-DSA-87 だけ（後で方式を足せるよう alg で分ける） */
export type SigningAlgorithm = PublicJwk["alg"];

/** 公開鍵（JWK）。秘密の部分（`priv` など）は持たない */
export type PublicJwk = {
  kty: "AKP";
  alg: "ML-DSA-87";
  pub: string;
  kid: string;
  use: "sig";
};

export interface KeyStore {
  /** 署名の方式 */
  readonly algorithm: SigningAlgorithm;
  /** 今使っている鍵の版（JWS の `kid`） */
  keyVersion(): Promise<string>;
  /** データに署名する。署名は ML-DSA-87 の 4,627 バイト */
  sign(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  /** 検証に使う公開鍵（今の版） */
  publicKey(): Promise<PublicJwk>;
  /** 検証に使える公開鍵の全部（今の版と、入れ替えの間だけ残す前の版） */
  publicKeys(): Promise<PublicJwk[]>;
  /** 署名を、`kid` の版の公開鍵で確かめる。知らない版なら false */
  verify(
    data: Uint8Array<ArrayBuffer>,
    signature: Uint8Array<ArrayBuffer>,
    kid: string,
  ): Promise<boolean>;
}
