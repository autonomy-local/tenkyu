import { type Component, createSignal, For, Show } from "solid-js";
import * as styles from "../App.css";
import type { AdminIdentity } from "../api/identities";
import {
  type FetchLike,
  type FoundPrincipal,
  formatTimestamp,
  type SearchBy,
  searchPrincipals,
} from "../api/principals";
import { PrincipalDetail } from "./PrincipalDetail";

type PrincipalSearchProps = {
  /** 検索の口（テストで差し替える） */
  fetcher?: FetchLike;
};

/**
 * 主体の検索画面（次-4c）。
 * 内部の ID またはメールアドレスで主体を検索し、紐づく認証手段の一覧を表示する。
 */
export const PrincipalSearch: Component<PrincipalSearchProps> = (props) => {
  const initialId =
    typeof window !== "undefined"
      ? (new URLSearchParams(window.location.search).get("id")?.trim() ?? "")
      : "";

  const [by, setBy] = createSignal<SearchBy>("id");
  const [query, setQuery] = createSignal(initialId);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [searched, setSearched] = createSignal(false);
  const [principals, setPrincipals] = createSignal<FoundPrincipal[]>([]);
  const [expandedId, setExpandedId] = createSignal<string | null>(null);

  const runSearch = async (autoExpandId?: string) => {
    setLoading(true);
    setError(null);
    setExpandedId(null);
    const result = await searchPrincipals(by(), query(), props.fetcher);
    setLoading(false);
    setSearched(true);
    if (!result.ok) {
      setError(result.error);
      setPrincipals([]);
      return;
    }
    setPrincipals(result.principals);
    if (
      autoExpandId &&
      result.principals.some((principal) => principal.id === autoExpandId)
    ) {
      setExpandedId(autoExpandId);
    }
  };

  if (initialId) {
    void runSearch(initialId);
  }

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    await runSearch();
  };

  const handleIdentitiesUpdated = (
    principalId: string,
    updatedIdentities: AdminIdentity[],
  ) => {
    setPrincipals((prev) =>
      prev.map((principal) =>
        principal.id === principalId
          ? {
              ...principal,
              identities: updatedIdentities.map(
                ({ provider, created_at, disabled_at }) => ({
                  provider,
                  created_at,
                  disabled_at,
                }),
              ),
            }
          : principal,
      ),
    );
  };

  return (
    <div class={styles.card}>
      <h2 class={styles.cardTitle}>主体の検索</h2>
      <p class={styles.cardDescription}>
        内部の
        ID（sub）またはメールアドレスで主体を検索し、登録されている認証手段を確認します。
      </p>

      <form class={styles.form} onSubmit={handleSubmit}>
        <div class={styles.modeGroup} role="radiogroup" aria-label="検索方法">
          <label class={styles.modeLabel}>
            <input
              type="radio"
              name="searchBy"
              value="id"
              checked={by() === "id"}
              onChange={() => setBy("id")}
            />
            内部 ID
          </label>
          <label class={styles.modeLabel}>
            <input
              type="radio"
              name="searchBy"
              value="email"
              checked={by() === "email"}
              onChange={() => setBy("email")}
            />
            メールアドレス
          </label>
        </div>

        <div class={styles.searchRow}>
          <input
            class={styles.input}
            type={by() === "email" ? "email" : "text"}
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder={by() === "id" ? "例: p-1" : "例: alice@example.org"}
            aria-label={by() === "id" ? "内部 ID" : "メールアドレス"}
          />
          <button class={styles.button} type="submit" disabled={loading()}>
            {loading() ? "検索中..." : "検索"}
          </button>
        </div>
      </form>

      <Show when={error()}>
        {(message) => (
          <div class={styles.alert} role="alert">
            {message()}
          </div>
        )}
      </Show>

      <Show when={searched() && !error()}>
        <div class={styles.resultSection}>
          <Show
            when={principals().length > 0}
            fallback={
              <p class={styles.cardDescription}>
                一致する主体は見つかりませんでした。
              </p>
            }
          >
            <For each={principals()} keyed={(principal) => principal.id}>
              {(principal) => (
                <div class={styles.principalBox}>
                  <div class={styles.principalIdRow}>
                    <span class={styles.badge}>主体 ID</span>
                    <span class={styles.mono}>{principal().id}</span>
                    <button
                      type="button"
                      class={styles.secondaryButton}
                      onClick={() =>
                        setExpandedId(
                          expandedId() === principal().id
                            ? null
                            : principal().id,
                        )
                      }
                    >
                      {expandedId() === principal().id
                        ? "手段・セッションを閉じる"
                        : "手段・セッションを管理"}
                    </button>
                  </div>
                  <table class={styles.table}>
                    <thead>
                      <tr>
                        <th class={styles.th}>認証手段</th>
                        <th class={styles.th}>登録日時</th>
                        <th class={styles.th}>状態</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={principal().identities}>
                        {(identity) => (
                          <tr>
                            <td class={styles.td}>
                              <span class={styles.mono}>
                                {identity.provider}
                              </span>
                            </td>
                            <td class={styles.td}>
                              {formatTimestamp(identity.created_at)}
                            </td>
                            <td class={styles.td}>
                              <Show
                                when={identity.disabled_at !== null}
                                fallback={
                                  <span class={styles.statusActive}>有効</span>
                                }
                              >
                                <span class={styles.statusDisabled}>
                                  無効化済み（
                                  {formatTimestamp(
                                    identity.disabled_at as number,
                                  )}
                                  ）
                                </span>
                              </Show>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                  <Show when={expandedId() === principal().id}>
                    <PrincipalDetail
                      principalId={principal().id}
                      fetcher={props.fetcher}
                      onIdentitiesUpdated={handleIdentitiesUpdated}
                    />
                  </Show>
                </div>
              )}
            </For>
          </Show>
        </div>
      </Show>
    </div>
  );
};
