// Workers のエラー監視と通知（Cloudflare Notification Policy、Issue #65）。
// 通知の宛先は Pulumi の設定（Pulumi.<スタック名>.yaml）から読み、リポジトリに直接書かない。
import * as cloudflare from "@pulumi/cloudflare";
import type * as pulumi from "@pulumi/pulumi";

export type MonitoringOptions = {
  accountId: string;
  config: pulumi.Config;
};

/**
 * 通知の宛先（alertEmail / alertWebhookUrl）が設定されている場合に、
 * Cloudflare の通知ポリシーを作成する。
 */
export const setupMonitoring = ({
  accountId,
  config,
}: MonitoringOptions): {
  notificationPolicyId?: pulumi.Output<string>;
} => {
  const alertEmail = config.get("alertEmail")?.trim();
  const alertWebhookUrl = config.getSecret("alertWebhookUrl");
  const alertType =
    config.get("workersAlertType") ?? "workers_observability_alert";
  const alertInterval = config.get("alertInterval") ?? "15m";

  const webhook = alertWebhookUrl
    ? new cloudflare.NotificationPolicyWebhooks("tenkyu-alert-webhook", {
        accountId,
        name: "Tenkyu Alert Webhook",
        url: alertWebhookUrl,
      })
    : undefined;

  if (!alertEmail && !webhook) {
    return {};
  }

  const mechanisms: cloudflare.types.input.NotificationPolicyMechanisms = {
    ...(alertEmail ? { emails: [{ id: alertEmail }] } : {}),
    ...(webhook ? { webhooks: [{ id: webhook.id }] } : {}),
  };

  const policy = new cloudflare.NotificationPolicy(
    "tenkyu-workers-error-alert",
    {
      accountId,
      name: "Tenkyu Workers Error Alert",
      description:
        "Tenkyu Worker のエラー率・異常およびメール送信失敗に伴う障害検知通知（#65）",
      enabled: true,
      alertType,
      alertInterval,
      mechanisms,
    },
  );

  return { notificationPolicyId: policy.id };
};
