/**
 * ログイン済みの利用者向けのパスキー管理（一覧・名前の変更・削除）。
 * どの操作も principalId で所有者を絞り、ほかの主体のパスキーを見せない・変えない・消さない。
 */
import { recordEvent } from "../../events/record";
import { PASSKEY_PROVIDER } from "./register";

/** 一覧に返すパスキー。公開鍵や資格情報 ID は返さない */
export type PasskeySummary = {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
};

export type ListPasskeysInput = {
  db: D1Database;
  principalId: string;
};

/** 主体が登録したパスキーの一覧を、新しい順（同じ時刻なら ID 順）で返す */
export const listPasskeys = async (
  input: ListPasskeysInput,
): Promise<PasskeySummary[]> => {
  const { results } = await input.db
    .prepare(
      "SELECT id, name, created_at, last_used_at FROM passkeys WHERE sub = ? ORDER BY created_at DESC, id",
    )
    .bind(input.principalId)
    .all<PasskeySummary>();
  return results;
};

export type RenamePasskeyInput = {
  db: D1Database;
  principalId: string;
  passkeyId: string;
  name: string;
};

export type RenamePasskeyResult =
  | { ok: true }
  | { ok: false; reason: "invalid_name" | "not_found" };

/** パスキーの表示名を変える。空文字（空白だけを含む）は断り、ほかの主体の行は変えない */
export const renamePasskey = async (
  input: RenamePasskeyInput,
): Promise<RenamePasskeyResult> => {
  const trimmed = input.name.trim();
  if (trimmed === "") return { ok: false, reason: "invalid_name" };
  const result = await input.db
    .prepare("UPDATE passkeys SET name = ? WHERE id = ? AND sub = ?")
    .bind(trimmed, input.passkeyId, input.principalId)
    .run();
  if (result.meta.changes === 0) return { ok: false, reason: "not_found" };
  return { ok: true };
};

export type DeletePasskeyInput = {
  db: D1Database;
  principalId: string;
  passkeyId: string;
  /** 操作元のサービス識別子（auth_events.service） */
  service: string;
  /** 今の時刻（UNIX エポック秒）。既定は Date.now() */
  now?: () => number;
};

export type DeletePasskeyResult =
  | { ok: true }
  | { ok: false; reason: "not_found" };

/**
 * 主体のパスキーを消す。passkeys と identities の両方から外し、消したパスキーではログインできなくする。
 * ほかの主体のパスキーは消さず、not_found を返す。
 * 削除の成否を auth_events に session_revoke として残す（docs/events.md）。
 */
export const deletePasskey = async (
  input: DeletePasskeyInput,
): Promise<DeletePasskeyResult> => {
  const now = (input.now ?? (() => Math.floor(Date.now() / 1000)))();
  const row = await input.db
    .prepare("SELECT credential_id FROM passkeys WHERE id = ? AND sub = ?")
    .bind(input.passkeyId, input.principalId)
    .first<{ credential_id: string }>();

  if (row === null) {
    await recordEvent(input.db, {
      type: "session_revoke",
      principalId: input.principalId,
      service: input.service,
      method: PASSKEY_PROVIDER,
      result: "failure",
      occurredAt: now,
    });
    return { ok: false, reason: "not_found" };
  }

  // 削除と成功イベントの記録を同じ D1 batch（トランザクション）で確定し、片方だけの反映を防ぐ
  await input.db.batch([
    input.db
      .prepare("DELETE FROM passkeys WHERE id = ? AND sub = ?")
      .bind(input.passkeyId, input.principalId),
    input.db
      .prepare(
        "DELETE FROM identities WHERE sub = ? AND provider = ? AND provider_subject = ?",
      )
      .bind(input.principalId, PASSKEY_PROVIDER, row.credential_id),
    input.db
      .prepare(
        "INSERT INTO auth_events (id, event_type, sub, service, amr, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        "session_revoke",
        input.principalId,
        input.service,
        PASSKEY_PROVIDER,
        "success",
        now,
      ),
  ]);
  return { ok: true };
};
