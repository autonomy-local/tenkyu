/**
 * 検証の口の約束（docs/contract.md）の型。Tenkyu と呼ぶ側のサービスが同じ型を使う。
 * 項目の追加は任意の項目として足す。削除・意味の変更は CONTRACT_VERSION を上げる（docs/contract.md の4）。
 */

/** 応答の形式の版（docs/contract.md の4）。 */
export const CONTRACT_VERSION = 1;
export type ContractVersion = typeof CONTRACT_VERSION;

/**
 * 呼ぶ側が検証の結果を覚えておいてよい秒数（docs/contract.md の3）。
 * 文書では案（60秒）。最終の秒数は PR のレビューで決める。
 */
export const VERIFY_RESULT_CACHE_TTL_SECONDS = 60;

/** 認証の手段（`amr`）。 */
export type AuthMethod = "email_code" | "firebase";

/** 認証の段階（`assurance`）。`amr` は手段、段階は強さとして分ける（#305）。 */
export const AUTH_ASSURANCES = ["email", "in_person"] as const;
export type AuthAssurance = (typeof AUTH_ASSURANCES)[number];

export const isAuthAssurance = (value: string): value is AuthAssurance =>
  (AUTH_ASSURANCES as readonly string[]).includes(value);

/** 検証の失敗の種類（docs/contract.md の2）。 */
export const VERIFY_FAILURE_REASONS = [
  "expired",
  "revoked",
  "limit_exceeded",
  "idle_timeout",
  "unknown",
] as const;
export type VerifyFailureReason = (typeof VERIFY_FAILURE_REASONS)[number];

// ── 1.1 セッションの検証 ───────────────────────────────

export type VerifySessionRequest = {
  /** クライアントから提示されたセッショントークン（平文） */
  token: string;
  /** 問い合わせ元のサービスの識別子（例：`engawa`、`bunko`） */
  service: string;
};

/** 検証に成功したときの返り値。連絡先（メールアドレスなど）の項目は持たない。 */
export type VerifySessionSuccess = {
  valid: true;
  /** 主体の ID（Mizucho の `principals.id`） */
  sub: string;
  /** 利用者が設定した表示名（OIDC の `name` クレーム）。未設定のときは省かれる */
  name?: string;
  service: string;
  amr: AuthMethod;
  /** 認証の段階。メールの6桁のコード等は `'email'`、対面で本人を確かめた端末は `'in_person'` */
  assurance: AuthAssurance;
  /** 認証が成功した時刻（UNIX エポック秒） */
  auth_time: number;
  /** セッションの絶対の有効期限（UNIX エポック秒） */
  expires_at: number;
  version: ContractVersion;
};

export type VerifySessionFailure = {
  valid: false;
  reason: VerifyFailureReason;
  version: ContractVersion;
};

export type VerifySessionResponse = VerifySessionSuccess | VerifySessionFailure;

// ── 1.2 ログアウト ─────────────────────────────────────

export type LogoutRequest = {
  /** 失効させるセッショントークン（平文） */
  token: string;
  service: string;
};

export type LogoutResponse = {
  revoked: boolean;
  version: ContractVersion;
};

// ── 1.3 /auth/* の転送 ─────────────────────────────────

/** `/auth/*` を転送するときに、要求元のサービスを伝えるヘッダー。 */
export const SERVICE_HEADER = "X-Tenkyu-Service";

export type AuthForwardRequest = {
  /** クライアントからサービスの Worker に届いた元の HTTP の要求 */
  request: Request;
  service: string;
};

export type AuthForwardResponse = {
  /** Tenkyu が作った HTTP の応答（HTML、リダイレクト、Set-Cookie、JSON） */
  response: Response;
};

// ── 1.4 認証手段（identity）の登録 ──────────────────────

export type RegisterIdentityRequest = {
  /** 登録するメールアドレス */
  email: string;
  /** 結び付ける主体の ID（Mizucho の `principals.id`） */
  principalId: string;
  /** 問い合わせ元のサービスの識別子（例：`bunko`） */
  service: string;
};

export const REGISTER_IDENTITY_FAILURE_REASONS = [
  "invalid_request",
  "forbidden",
  "already_linked",
  "identity_disabled",
] as const;
export type RegisterIdentityFailureReason =
  (typeof REGISTER_IDENTITY_FAILURE_REASONS)[number];

export type RegisterIdentitySuccess = {
  ok: true;
  principalId: string;
  /** 新しく行を作ったら true、同じ principalId に既に結び付いていて冪等に返したら false */
  created: boolean;
  version: ContractVersion;
};

export type RegisterIdentityFailure = {
  ok: false;
  reason: RegisterIdentityFailureReason;
  version: ContractVersion;
};

export type RegisterIdentityResponse =
  | RegisterIdentitySuccess
  | RegisterIdentityFailure;

// ── 1.5 メールアドレスからの主体の照会 ──────────────────

export type LookupIdentityRequest = {
  /** 照会するメールアドレス */
  email: string;
  /** 問い合わせ元のサービスの識別子（例：`bunko`） */
  service: string;
};

export type LookupIdentityFailureReason = "invalid_request" | "forbidden";

export type LookupIdentityResponse =
  | {
      ok: true;
      /** 有効な結び付けのある主体の ID。無い（無効化済みを含む）ときは null */
      principalId: string | null;
      version: ContractVersion;
    }
  | {
      ok: false;
      reason: LookupIdentityFailureReason;
      version: ContractVersion;
    };
