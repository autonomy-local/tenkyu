// Tenkyu の配備先（Cloudflare）の構成。
// D1 データベース、Worker の設定・バインディング・秘密の値・Cron・非公開設定を宣言する（Issue #57, #63）。
// Cloudflare Access（ポリシー・管理ホスト名）は #81 で足す。
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as cloudflare from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { setupAccessApp, setupAdminDomain } from "./access";
import { setupMonitoring } from "./monitoring";

const config = new pulumi.Config();

// アカウントの ID はスタックの設定から読む（Pulumi.example.yaml）。API トークンは環境変数 CLOUDFLARE_API_TOKEN
const accountId = config.require("accountId");
const databaseName = config.get("databaseName") ?? "tenkyu-db";
const primaryLocationHint = config.get("primaryLocationHint") ?? "apac";

// Worker の基本設定
const workerName = config.get("workerName") ?? "tenkyu";
const compatibilityDate = config.get("compatibilityDate") ?? "2024-04-05";
const compatibilityFlags = config.getObject<string[]>("compatibilityFlags") ?? [
  "webcrypto_modern_algorithms",
];
const observabilityEnabled = config.getBoolean("observabilityEnabled") ?? true;
const principalsBackend = config.get("principalsBackend") ?? "d1";
// ログインのレート制限の namespace。同じアカウントの staging と本番でカウンターを共有しないよう、スタックごとに分ける（wrangler.toml と合わせる）
const loginRateLimitNamespaceId =
  config.get("loginRateLimitNamespaceId") ?? "1001";
const firebaseEnabled = config.get("firebaseEnabled") ?? "false";
const mailer = config.get("mailer") ?? "resend";
const mailFrom = config.get("mailFrom");
const ledgerServiceName = config.get("ledgerServiceName");
const ledgerEntrypoint = config.get("ledgerEntrypoint");
const identityRegisterAllowedServices = config.get(
  "identityRegisterAllowedServices",
);
const accessTeamDomain = config.get("accessTeamDomain");
const access = setupAccessApp({ accountId, config });
const adminHost = access.adminHost;
const accessAud = access.accessAppAud ?? config.get("accessAud");
const workerBundlePath = path.resolve(
  __dirname,
  config.get("workerBundlePath") ?? "../../dist/worker/index.js",
);
const allowPlaceholderWorker =
  config.getBoolean("allowPlaceholderWorker") ?? false;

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

// Worker のバインディング（D1、Service Bindings、環境変数、秘密の値）
const bindings: pulumi.Input<cloudflare.types.input.WorkersScriptBinding>[] = [
  {
    name: "DB",
    type: "d1",
    id: db.id,
  },
  {
    name: "PRINCIPALS_BACKEND",
    type: "plain_text",
    text: principalsBackend,
  },
  {
    name: "FIREBASE_ENABLED",
    type: "plain_text",
    text: firebaseEnabled,
  },
  {
    name: "MAILER",
    type: "plain_text",
    text: mailer,
  },
  {
    name: "LOGIN_IP_RATE_LIMITER",
    type: "ratelimit",
    namespaceId: loginRateLimitNamespaceId,
    simple: {
      limit: 10,
      period: 60,
    },
  },
];

// 任意の設定値（vars）
const optionalPlainVars: Array<[string, pulumi.Input<string> | undefined]> = [
  ["MAIL_FROM", mailFrom],
  ["ADMIN_HOST", adminHost],
  ["ACCESS_TEAM_DOMAIN", accessTeamDomain],
  ["ACCESS_AUD", accessAud],
  ["IDENTITY_REGISTER_ALLOWED_SERVICES", identityRegisterAllowedServices],
];
for (const [name, text] of optionalPlainVars) {
  if (text !== undefined && (typeof text !== "string" || text.trim() !== "")) {
    bindings.push({ name, type: "plain_text", text });
  }
}

// Mizucho（主体の台帳 Worker）への Service Binding
if (ledgerServiceName && ledgerServiceName.trim() !== "") {
  bindings.push({
    name: "LEDGER",
    type: "service",
    service: ledgerServiceName.trim(),
    ...(ledgerEntrypoint && ledgerEntrypoint.trim() !== ""
      ? { entrypoint: ledgerEntrypoint.trim() }
      : {}),
  });
}

// 秘密の値（Pulumi の暗号化設定 secret から読む。リポジトリに平文を書かない）
const secretBindings: Array<[string, string]> = [
  ["EMAIL_HASH_KEY", "emailHashKey"],
  ["PAIRWISE_KEY", "pairwiseKey"],
  ["RESEND_API_KEY", "resendApiKey"],
  ["SIGNING_KEY_JWK", "signingKeyJwk"],
  ["SIGNING_KEY_JWK_PREVIOUS", "signingKeyJwkPrevious"],
];
for (const [bindingName, configKey] of secretBindings) {
  const secretValue = config.getSecret(configKey);
  if (secretValue) {
    bindings.push({
      name: bindingName,
      type: "secret_text",
      text: secretValue,
    });
  }
}

// 設定変更時に 503 の仮コードで本体を上書きしないよう、ビルド済みの Worker バンドルを使う。
// 初回作成時などバンドルがない場合は、allowPlaceholderWorker=true を明示したときのみ仮コードを許可する。
const resolveWorkerCode = (): {
  content?: string;
  contentFile?: string;
  contentSha256?: string;
} => {
  if (fs.existsSync(workerBundlePath)) {
    const bytes = fs.readFileSync(workerBundlePath);
    return {
      contentFile: workerBundlePath,
      contentSha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    };
  }
  if (allowPlaceholderWorker) {
    return {
      content:
        "export default { fetch() { return new Response('not deployed yet', { status: 503 }); } };",
    };
  }
  throw new Error(
    `Worker のビルド済みバンドル (${workerBundlePath}) が見つかりません。先に \`npx wrangler deploy --dry-run --outdir dist/worker\` を実行してください（初回プレビューのみ allowPlaceholderWorker: true で仮コードを使えます）。`,
  );
};

const worker = new cloudflare.WorkersScript("tenkyu-worker", {
  accountId,
  scriptName: workerName,
  mainModule: path.basename(workerBundlePath),
  ...resolveWorkerCode(),
  compatibilityDate,
  compatibilityFlags,
  observability: {
    enabled: observabilityEnabled,
  },
  keepAssets: true,
  keepBindings: ["assets"],
  bindings,
});

// 内部専用（workers.dev およびプレビュー URL を無効化。ADR 0001、.tours/infra.tour）
new cloudflare.WorkersScriptSubdomain("tenkyu-worker-subdomain", {
  accountId,
  scriptName: worker.scriptName,
  enabled: false,
  previewsEnabled: false,
});

// 期限切れデータ削除の Cron Trigger（wrangler.toml の [triggers] と同じ）
new cloudflare.WorkersCronTrigger("tenkyu-worker-cron", {
  accountId,
  scriptName: worker.scriptName,
  schedules: [{ cron: "30 18 * * *" }],
});

// 管理用のホスト名（Workers Custom Domain、#81）
const adminDomain = setupAdminDomain({
  accountId,
  config,
  adminHost,
  service: worker.scriptName,
});
// wrangler.toml の database_id に入れる値
export const d1DatabaseId = db.id;
export const d1DatabaseName = db.name;
// 呼ぶ側のサービス（engawa、bunko 等）が Service Binding で参照する Worker 名
export const workerScriptName = worker.scriptName;
// 管理用のホスト名と Access アプリの aud（#81）
export const adminHostname = adminHost;
export const accessAppAud = access.accessAppAud;
export const accessPolicyId = access.accessPolicyId;
export const adminDomainId = adminDomain.adminDomainId;

// エラー監視・通知（#65）
const monitoring = setupMonitoring({ accountId, config });
export const notificationPolicyId = monitoring.notificationPolicyId;
