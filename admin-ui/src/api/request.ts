import type { FetchLike } from "./principals";

export type RequestJsonResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/**
 * 管理 API へ JSON リクエストを送り、共通のエラー処理を行う。
 */
export const requestJson = async <T>(
  url: string,
  init: RequestInit,
  fallbackError: string,
  fetcher: FetchLike = fetch,
): Promise<RequestJsonResult<T>> => {
  let res: Response;
  try {
    res = await fetcher(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...init.headers,
      },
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
        : `${fallbackError} (${res.status})`;
    return { ok: false, error: message };
  }

  return { ok: true, data: data as T };
};
