-- パスキー廃止（ADR 0002・ADR 0008、#272）に伴い、
-- 消す対象の主体ごとに auth_events へ記録を残したうえで、
-- identities の provider='passkey' 行および passkeys・passkey_challenges 表を削除する。

INSERT INTO auth_events (id, event_type, sub, service, amr, result, created_at)
SELECT
  lower(hex(randomblob(16))),
  'admin_action',
  sub,
  'system',
  NULL,
  'success',
  CAST(strftime('%s', 'now') AS INTEGER)
FROM (
  SELECT DISTINCT sub FROM identities WHERE provider = 'passkey'
  UNION
  SELECT DISTINCT sub FROM passkeys
);

DELETE FROM identities WHERE provider = 'passkey';

DROP INDEX IF EXISTS idx_passkeys_sub;
DROP TABLE IF EXISTS passkeys;

DROP INDEX IF EXISTS idx_passkey_challenges_expires_at;
DROP TABLE IF EXISTS passkey_challenges;
