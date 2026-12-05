-- 対面での本人確認に基づく回復のコード（docs/schema.md の 7.）。コードはハッシュで持ち、平文は持たない
CREATE TABLE recovery_codes (
  id TEXT PRIMARY KEY NOT NULL,
  sub TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  issued_by TEXT NOT NULL,
  document_type TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_recovery_codes_code_hash ON recovery_codes (code_hash);
CREATE INDEX idx_recovery_codes_sub ON recovery_codes (sub);

-- 対面での本人確認・回復コード発行・使用の記録に、担当者と書類の種類を残す（docs/schema.md の 3.）
ALTER TABLE auth_events ADD COLUMN actor_sub TEXT;
ALTER TABLE auth_events ADD COLUMN document_type TEXT;
