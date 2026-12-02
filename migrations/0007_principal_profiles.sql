-- 主体の表示名（docs/schema.md の 8.）。利用者が設定する任意の表示名（name）だけを置き、連絡先情報は持たない
CREATE TABLE principal_profiles (
  sub TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
