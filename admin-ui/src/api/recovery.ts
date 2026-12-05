import type { FetchLike } from "./principals";
import { requestJson } from "./request";

/** 対面での本人確認に使える書類の種類 */
export const DOCUMENT_TYPE_OPTIONS = [
  { value: "mynumber_card", label: "マイナンバーカード" },
  { value: "drivers_license", label: "運転免許証" },
  { value: "passport", label: "パスポート" },
  { value: "residence_card", label: "在留カード" },
  { value: "other", label: "その他の公的書類" },
] as const;

export type DocumentTypeValue = (typeof DOCUMENT_TYPE_OPTIONS)[number]["value"];

export type IssuedRecoveryCode = {
  id: string;
  code: string;
  expires_at: number;
  document_type: DocumentTypeValue;
};

export type IssueRecoveryCodeResult =
  | { ok: true; recoveryCode: IssuedRecoveryCode }
  | { ok: false; error: string };

/**
 * 対面での本人確認の記録を付けて回復コードを発行する口
 * （POST /admin/api/principals/:id/recovery-codes）を呼ぶ。
 */
export const issueAdminRecoveryCode = async (
  principalId: string,
  documentType: DocumentTypeValue,
  fetcher: FetchLike = fetch,
): Promise<IssueRecoveryCodeResult> => {
  const id = principalId.trim();
  if (!id) {
    return { ok: false, error: "主体 ID を指定してください。" };
  }

  const res = await requestJson<Partial<IssuedRecoveryCode>>(
    `/admin/api/principals/${encodeURIComponent(id)}/recovery-codes`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document_type: documentType }),
    },
    "回復コードの発行に失敗しました",
    fetcher,
  );
  if (!res.ok) return res;

  if (
    typeof res.data?.id !== "string" ||
    typeof res.data?.code !== "string" ||
    typeof res.data?.expires_at !== "number"
  ) {
    return { ok: false, error: "回復コードの応答形式が不正です。" };
  }

  return {
    ok: true,
    recoveryCode: {
      id: res.data.id,
      code: res.data.code,
      expires_at: res.data.expires_at,
      document_type:
        (res.data.document_type as DocumentTypeValue) ?? documentType,
    },
  };
};
