import type { FetchLike } from "./principals";
import { requestJson } from "./request";

/** 主体に紐づく認証の手段（GET /admin/api/principals/:id/identities の応答要素） */
export type AdminIdentity = {
  id: string;
  provider: string;
  created_at: number;
  disabled_at: number | null;
};

export type FetchIdentitiesResult =
  | { ok: true; identities: AdminIdentity[] }
  | { ok: false; error: string };

export type DisableIdentityResult =
  | { ok: true; disabled: boolean }
  | { ok: false; error: string };

/**
 * 主体の認証の手段一覧の口（GET /admin/api/principals/:id/identities）を呼ぶ。
 * テストや開発時に fetcher を差し替えられる。
 */
export const fetchPrincipalIdentities = async (
  principalId: string,
  fetcher: FetchLike = fetch,
): Promise<FetchIdentitiesResult> => {
  const id = principalId.trim();
  if (!id) {
    return { ok: false, error: "主体 ID を指定してください。" };
  }

  const res = await requestJson<{ identities?: unknown }>(
    `/admin/api/principals/${encodeURIComponent(id)}/identities`,
    { method: "GET" },
    "認証の手段の取得に失敗しました",
    fetcher,
  );
  if (!res.ok) return res;

  const identities = Array.isArray(res.data?.identities)
    ? (res.data.identities as AdminIdentity[])
    : [];
  return { ok: true, identities };
};

/**
 * 認証の手段の無効化の口（POST /admin/api/identities/:id/disable）を呼ぶ。
 * テストや開発時に fetcher を差し替えられる。
 */
export const disableIdentity = async (
  identityId: string,
  fetcher: FetchLike = fetch,
): Promise<DisableIdentityResult> => {
  const id = identityId.trim();
  if (!id) {
    return { ok: false, error: "認証の手段 ID を指定してください。" };
  }

  const res = await requestJson<{ disabled?: unknown }>(
    `/admin/api/identities/${encodeURIComponent(id)}/disable`,
    { method: "POST" },
    "認証の手段の無効化に失敗しました",
    fetcher,
  );
  if (!res.ok) return res;

  return { ok: true, disabled: res.data?.disabled === true };
};
