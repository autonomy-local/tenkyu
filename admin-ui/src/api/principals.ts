/** 主体に紐づく認証手段（GET /admin/api/principals の応答要素） */
export type PrincipalIdentity = {
  provider: string;
  created_at: number;
  disabled_at: number | null;
};

/** 検索で見つかった主体（GET /admin/api/principals の応答要素） */
export type FoundPrincipal = {
  id: string;
  identities: PrincipalIdentity[];
};

export type SearchBy = "id" | "email";

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type SearchPrincipalsResult =
  | { ok: true; principals: FoundPrincipal[] }
  | { ok: false; error: string };

/**
 * 主体の検索の口（GET /admin/api/principals?id=... / ?email=...）を呼ぶ。
 * テストや開発時に fetcher を差し替えられる。
 */
export const searchPrincipals = async (
  by: SearchBy,
  rawQuery: string,
  fetcher: FetchLike = fetch,
): Promise<SearchPrincipalsResult> => {
  const query = rawQuery.trim();
  if (!query) {
    return {
      ok: false,
      error:
        by === "id"
          ? "内部の ID を入力してください。"
          : "メールアドレスを入力してください。",
    };
  }
  const params = new URLSearchParams({ [by]: query });
  let res: Response;
  try {
    res = await fetcher(`/admin/api/principals?${params.toString()}`, {
      headers: { Accept: "application/json" },
    });
  } catch {
    return {
      ok: false,
      error: "通信に失敗しました。時間をおいてもう一度お試しください。",
    };
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: `応答を読み取れませんでした (${res.status})` };
  }
  if (!res.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof (data as { error: unknown }).error === "string"
        ? (data as { error: string }).error
        : `検索に失敗しました (${res.status})`;
    return { ok: false, error: message };
  }
  const principals =
    typeof data === "object" &&
    data !== null &&
    "principals" in data &&
    Array.isArray((data as { principals: unknown }).principals)
      ? ((data as { principals: FoundPrincipal[] }).principals ?? [])
      : [];
  return { ok: true, principals };
};

/** UNIX エポック秒を日本時間の読みやすい日時に整形する */
export const formatTimestamp = (epochSeconds: number): string =>
  new Date(epochSeconds * 1000).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
  });
