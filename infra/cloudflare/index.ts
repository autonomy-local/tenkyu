// Tenkyu の配備先（Cloudflare）の構成。今は D1 だけ（Issue #57）。
// Worker の設定、Service Bindings、秘密の値は今-6c で足す。
import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { setupMonitoring } from "./monitoring";

const config = new pulumi.Config();

// アカウントの ID はスタックの設定から読む（Pulumi.example.yaml）。API トークンは環境変数 CLOUDFLARE_API_TOKEN
const accountId = config.require("accountId");
const databaseName = config.get("databaseName") ?? "tenkyu-db";
const primaryLocationHint = config.get("primaryLocationHint") ?? "apac";

const db = new cloudflare.D1Database(
  "tenkyu-db",
  {
    accountId,
    name: databaseName,
    primaryLocationHint,
  },
  // 認証の記録と利用者の台帳が入る。誤って消さない（消すときは protect を外してから）
  { protect: true },
);

// wrangler.toml の database_id に入れる値
export const d1DatabaseId = db.id;
export const d1DatabaseName = db.name;

// エラー監視・通知（#65）
const monitoring = setupMonitoring({ accountId, config });
export const notificationPolicyId = monitoring.notificationPolicyId;
