// 管理画面・管理 API 用の Cloudflare Access アプリ、ポリシー、管理用ホスト名（Issue #81）。
// 運営者の一覧（adminOperators）は Pulumi の設定から読み、リポジトリに直接書かない。
import * as cloudflare from "@pulumi/cloudflare";
import type * as pulumi from "@pulumi/pulumi";

export type AccessAppOptions = {
  accountId: string;
  config: pulumi.Config;
};

export type AdminAccessResult = {
  adminHost?: string;
  accessAppAud?: pulumi.Output<string>;
  accessPolicyId?: pulumi.Output<string>;
};

/**
 * adminHost が設定されている場合、Cloudflare Access のポリシーとアプリを作成する。
 * 運営者のメールアドレス一覧（adminOperators）が空のときは例外で止める（誤って誰でも通る設定を作らない）。
 */
export const setupAccessApp = ({
  accountId,
  config,
}: AccessAppOptions): AdminAccessResult => {
  const adminHost = config.get("adminHost")?.trim();
  if (!adminHost) {
    return {};
  }

  const operators = (config.getObject<string[]>("adminOperators") ?? [])
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  if (operators.length === 0) {
    throw new Error(
      "adminHost を設定する場合は adminOperators（許可する運営者のメールアドレス一覧）を指定してください",
    );
  }

  const sessionDuration = config.get("accessSessionDuration") ?? "8h";

  const policy = new cloudflare.ZeroTrustAccessPolicy("tenkyu-admin-policy", {
    accountId,
    name: "Tenkyu Admin Operators",
    decision: "allow",
    includes: operators.map((email) => ({ email: { email } })),
  });

  const app = new cloudflare.ZeroTrustAccessApplication("tenkyu-admin-app", {
    accountId,
    name: "Tenkyu Admin",
    type: "self_hosted",
    domain: adminHost,
    destinations: [{ type: "public", uri: adminHost }],
    sessionDuration,
    httpOnlyCookieAttribute: true,
    sameSiteCookieAttribute: "lax",
    appLauncherVisible: false,
    policies: [{ id: policy.id, precedence: 1 }],
  });

  return {
    adminHost,
    accessAppAud: app.aud,
    accessPolicyId: policy.id,
  };
};

/**
 * 管理用のホスト名（Workers Custom Domain）を Worker に結び付ける。
 */
export const setupAdminDomain = ({
  accountId,
  config,
  adminHost,
  service,
}: {
  accountId: string;
  config: pulumi.Config;
  adminHost?: string;
  service: pulumi.Input<string>;
}): { adminDomainId?: pulumi.Output<string> } => {
  if (!adminHost) {
    return {};
  }

  const zoneId = config.get("adminZoneId")?.trim();
  const zoneName = config.get("adminZoneName")?.trim();

  const domain = new cloudflare.WorkersCustomDomain("tenkyu-admin-domain", {
    accountId,
    hostname: adminHost,
    service,
    enabled: true,
    previewsEnabled: false,
    ...(zoneId ? { zoneId } : {}),
    ...(zoneName ? { zoneName } : {}),
  });

  return { adminDomainId: domain.id };
};
