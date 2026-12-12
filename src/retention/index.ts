/**
 * 期限を過ぎた記録・コード・セッション・ログインの途中の状態を消す（docs/data-retention.md の「データごとの期限」、次-8b）。
 * Cron Trigger（src/index.ts の scheduled）から1日に1回呼ぶ。消した行は戻せない（D1 の Time Travel の間を除く）。
 */

const DAY = 24 * 60 * 60;

/** 消すまでの日数。docs/data-retention.md の〔案〕の値を既定にする */
export type RetentionConfig = {
  /** auth_events：記録してから */
  authEventsDays: number;
  /** email_codes：有効期限を過ぎたか使ったあと */
  emailCodesDays: number;
  /** sessions：切れたか失効したあと */
  sessionsDays: number;
  /** pending_logins：有効期限を過ぎたか使ったあと */
  pendingLoginsDays: number;
};

export const DEFAULT_RETENTION: RetentionConfig = {
  authEventsDays: 365,
  emailCodesDays: 1,
  sessionsDays: 30,
  pendingLoginsDays: 1,
};

/** 設定（Workers の vars）の名前。どれも任意で、ないときは既定の値を使う */
export type RetentionEnv = {
  RETENTION_AUTH_EVENTS_DAYS?: string;
  RETENTION_EMAIL_CODES_DAYS?: string;
  RETENTION_SESSIONS_DAYS?: string;
  RETENTION_PENDING_LOGINS_DAYS?: string;
};

const parseDays = (
  name: string,
  value: string | undefined,
  fallback: number,
): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const days = Number(value);
  // 0 や負の値、数でない値で、消してはいけない行まで消さないように止める
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(`${name} は1以上の整数（日数）にしてください`);
  }
  return days;
};

/** 設定から期限を読む。値がおかしいときは例外で止める */
export const retentionFromEnv = (env: RetentionEnv): RetentionConfig => ({
  authEventsDays: parseDays(
    "RETENTION_AUTH_EVENTS_DAYS",
    env.RETENTION_AUTH_EVENTS_DAYS,
    DEFAULT_RETENTION.authEventsDays,
  ),
  emailCodesDays: parseDays(
    "RETENTION_EMAIL_CODES_DAYS",
    env.RETENTION_EMAIL_CODES_DAYS,
    DEFAULT_RETENTION.emailCodesDays,
  ),
  sessionsDays: parseDays(
    "RETENTION_SESSIONS_DAYS",
    env.RETENTION_SESSIONS_DAYS,
    DEFAULT_RETENTION.sessionsDays,
  ),
  pendingLoginsDays: parseDays(
    "RETENTION_PENDING_LOGINS_DAYS",
    env.RETENTION_PENDING_LOGINS_DAYS,
    DEFAULT_RETENTION.pendingLoginsDays,
  ),
});

export type PurgeResult = {
  authEvents: number;
  emailCodes: number;
  sessions: number;
  pendingLogins: number;
};

/** 期限を過ぎた行を4つの表から消し、消した行の数を返す。`now` は UNIX エポック秒 */
export const purgeExpired = async (
  db: D1Database,
  now: number,
  config: RetentionConfig = DEFAULT_RETENTION,
): Promise<PurgeResult> => {
  const [authEvents, emailCodes, sessions, pendingLogins] = await db.batch([
    db
      .prepare("DELETE FROM auth_events WHERE created_at < ?")
      .bind(now - config.authEventsDays * DAY),
    db
      .prepare(
        "DELETE FROM email_codes WHERE expires_at < ?1 OR (consumed_at IS NOT NULL AND consumed_at < ?1)",
      )
      .bind(now - config.emailCodesDays * DAY),
    db
      .prepare(
        "DELETE FROM sessions WHERE expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)",
      )
      .bind(now - config.sessionsDays * DAY),
    db
      .prepare(
        "DELETE FROM pending_logins WHERE expires_at < ?1 OR (consumed_at IS NOT NULL AND consumed_at < ?1)",
      )
      .bind(now - config.pendingLoginsDays * DAY),
  ]);
  return {
    authEvents: authEvents.meta.changes,
    emailCodes: emailCodes.meta.changes,
    sessions: sessions.meta.changes,
    pendingLogins: pendingLogins.meta.changes,
  };
};

export type DeletePrincipalResult = {
  identities: number;
  sessions: number;
  emailCodes: number;
  pendingLogins: number;
  authEvents: number;
  principalProfiles: number;
};

/**
 * 退会のとき、主体のデータを消す（docs/data-retention.md の「退会のとき」、次-8c）。
 * identities・sessions・email_codes・pending_logins・principal_profiles を物理削除し、
 * auth_events は sub を NULL にして匿名化する。
 */
export const deletePrincipal = async (
  db: D1Database,
  sub: string,
): Promise<DeletePrincipalResult> => {
  const [
    emailCodes,
    pendingLogins,
    identities,
    sessions,
    authEvents,
    principalProfiles,
  ] = await db.batch([
    db
      .prepare(
        "DELETE FROM email_codes WHERE destination_hash IN (SELECT provider_subject FROM identities WHERE sub = ? AND provider = 'email_code')",
      )
      .bind(sub),
    // 宛先のハッシュで当たる途中の状態も、identities を消す前に消す
    db
      .prepare(
        "DELETE FROM pending_logins WHERE destination_hash IN (SELECT provider_subject FROM identities WHERE sub = ? AND provider = 'email_code')",
      )
      .bind(sub),
    db.prepare("DELETE FROM identities WHERE sub = ?").bind(sub),
    db.prepare("DELETE FROM sessions WHERE sub = ?").bind(sub),
    db.prepare("UPDATE auth_events SET sub = NULL WHERE sub = ?").bind(sub),
    db.prepare("DELETE FROM principal_profiles WHERE sub = ?").bind(sub),
  ]);
  return {
    identities: identities.meta.changes,
    sessions: sessions.meta.changes,
    emailCodes: emailCodes.meta.changes,
    pendingLogins: pendingLogins.meta.changes,
    authEvents: authEvents.meta.changes,
    principalProfiles: principalProfiles.meta.changes,
  };
};
