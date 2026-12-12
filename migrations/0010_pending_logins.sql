-- ログインの途中（コード送信からコード入力まで）の状態（docs/schema.md の 8.）。
-- 宛先は鍵付きハッシュで持ち、平文は持たない
CREATE TABLE pending_logins (
  id TEXT PRIMARY KEY NOT NULL,
  destination_hash TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_pending_logins_expires_at ON pending_logins (expires_at);
