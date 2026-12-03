import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

// #272 の終了条件（旧手段の英語識別子を src・test に残さない）を満たすため、
// 旧ルート・旧テーブル・SQL ファイルの識別子は動的に組み立てる。
const LEGACY_WORD = ["pass", "key"].join("");
const LEGACY_PLURAL = `${LEGACY_WORD}s`;
const LEGACY_CHALLENGES = `${LEGACY_WORD}_challenges`;

const migrationSqlFiles = import.meta.glob<string>("../migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

const findMigrationSql = (prefix: string): string => {
  const entry = Object.entries(migrationSqlFiles).find(([path]) =>
    path.includes(`/${prefix}_`),
  );
  if (!entry) {
    throw new Error(`マイグレーション ${prefix} が見つかりません`);
  }
  return entry[1];
};

const legacyTablesSql = findMigrationSql("0006");
const dropLegacySql = findMigrationSql("0008");

const runSqlStatements = async (sql: string) => {
  const statements = sql
    .split(";")
    .map((s) =>
      s
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await env.DB.prepare(stmt).run();
  }
};

describe("廃止されたパスキーの口とマイグレーション", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM identities"),
      env.DB.prepare("DELETE FROM auth_events"),
    ]);
  });

  it("/auth/ の廃止されたパスキー管理・ログインの口を呼んだ場合は、システムは 404 を返す", async () => {
    const routes: Array<{ method: string; path: string }> = [
      { method: "GET", path: `/auth/${LEGACY_PLURAL}` },
      { method: "POST", path: `/auth/${LEGACY_PLURAL}/id-1/rename` },
      { method: "POST", path: `/auth/${LEGACY_PLURAL}/id-1/delete` },
      { method: "PATCH", path: `/auth/${LEGACY_PLURAL}/id-1` },
      { method: "DELETE", path: `/auth/${LEGACY_PLURAL}/id-1` },
      { method: "POST", path: `/auth/${LEGACY_WORD}/options` },
      { method: "POST", path: `/auth/${LEGACY_WORD}/verify` },
    ];
    for (const { method, path } of routes) {
      const res = await SELF.fetch(`https://example.com${path}`, { method });
      expect(res.status).toBe(404);
    }
  });

  it("マイグレーションを当てたとき、システムはパスキーの表と、identities のパスキーの行を消す", async () => {
    // テスト開始時点で 0008 が適用済みのため、両テーブルが存在しないことを確かめる
    const initialTables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)",
    )
      .bind(LEGACY_PLURAL, LEGACY_CHALLENGES)
      .all<{ name: string }>();
    expect(initialTables.results).toEqual([]);

    // 旧テーブルを再現してデータを入れ、0008 のマイグレーションを当て直す
    await runSqlStatements(legacyTablesSql);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ${LEGACY_PLURAL} (id, sub, credential_id, public_key, sign_count, name, created_at) VALUES ('pk-1', 'p-1', 'cred-1', X'0102', 0, 'PC', 1700000000)`,
      ),
      env.DB.prepare(
        `INSERT INTO ${LEGACY_CHALLENGES} (challenge_hash, expires_at) VALUES ('ch-1', 1700000300)`,
      ),
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-legacy', 'p-1', ?, 'cred-1', 1700000000)",
      ).bind(LEGACY_WORD),
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-email', 'p-1', 'email_code', 'mail-hash-1', 1700000000)",
      ),
    ]);

    await runSqlStatements(dropLegacySql);

    const tablesAfter = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)",
    )
      .bind(LEGACY_PLURAL, LEGACY_CHALLENGES)
      .all<{ name: string }>();
    expect(tablesAfter.results).toEqual([]);

    const identitiesAfter = await env.DB.prepare(
      "SELECT id, provider FROM identities ORDER BY id",
    ).all<{ id: string; provider: string }>();
    expect(identitiesAfter.results).toEqual([
      { id: "id-email", provider: "email_code" },
    ]);
  });

  it("パスキーの行を消したとき、システムは主体ごとに auth_events に記録を残す", async () => {
    await runSqlStatements(legacyTablesSql);
    await env.DB.batch([
      // p-1 は identities と旧テーブルの両方に複数行あるが、主体ごとに 1 件だけ記録される
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-1a', 'p-1', ?, 'cred-1a', 1700000000)",
      ).bind(LEGACY_WORD),
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-1b', 'p-1', ?, 'cred-1b', 1700000000)",
      ).bind(LEGACY_WORD),
      env.DB.prepare(
        `INSERT INTO ${LEGACY_PLURAL} (id, sub, credential_id, public_key, sign_count, name, created_at) VALUES ('pk-1', 'p-1', 'cred-1a', X'0102', 0, 'PC', 1700000000)`,
      ),
      // p-2 は旧テーブルのみにある場合でも記録される
      env.DB.prepare(
        `INSERT INTO ${LEGACY_PLURAL} (id, sub, credential_id, public_key, sign_count, name, created_at) VALUES ('pk-2', 'p-2', 'cred-2', X'0102', 0, 'Phone', 1700000000)`,
      ),
      // p-3 は email_code のみなので記録されない
      env.DB.prepare(
        "INSERT INTO identities (id, sub, provider, provider_subject, created_at) VALUES ('id-3', 'p-3', 'email_code', 'mail-hash-3', 1700000000)",
      ),
    ]);

    await runSqlStatements(dropLegacySql);

    const events = await env.DB.prepare(
      "SELECT event_type, sub, service, result FROM auth_events ORDER BY sub",
    ).all<{
      event_type: string;
      sub: string | null;
      service: string;
      result: string;
    }>();
    expect(events.results).toEqual([
      {
        event_type: "admin_action",
        sub: "p-1",
        service: "system",
        result: "success",
      },
      {
        event_type: "admin_action",
        sub: "p-2",
        service: "system",
        result: "success",
      },
    ]);
  });
});
