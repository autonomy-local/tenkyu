import {
  type Component,
  createEffect,
  createSignal,
  For,
  Show,
} from "solid-js";
import * as styles from "../App.css";
import {
  type AdminIdentity,
  disableIdentity,
  fetchPrincipalIdentities,
} from "../api/identities";
import { type FetchLike, formatTimestamp } from "../api/principals";
import {
  fetchPrincipalSessions,
  type PrincipalSession,
  revokeSession,
} from "../api/sessions";

type PrincipalDetailProps = {
  principalId: string;
  /** API 呼び出しの口（テストで差し替える） */
  fetcher?: FetchLike;
};

const shortId = (id: string): string =>
  id.length > 16 ? `${id.slice(0, 12)}…` : id;

/**
 * 主体の認証の手段一覧と無効化、セッション一覧と失効の操作パネル（次-4d）。
 */
export const PrincipalDetail: Component<PrincipalDetailProps> = (props) => {
  const [identities, setIdentities] = createSignal<AdminIdentity[]>([]);
  const [sessions, setSessions] = createSignal<PrincipalSession[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [busyIdentityId, setBusyIdentityId] = createSignal<string | null>(null);
  const [busySessionId, setBusySessionId] = createSignal<string | null>(null);

  const loadAll = async (principalId: string) => {
    setLoading(true);
    setError(null);
    const [identRes, sessRes] = await Promise.all([
      fetchPrincipalIdentities(principalId, props.fetcher),
      fetchPrincipalSessions(principalId, props.fetcher),
    ]);
    setLoading(false);

    if (!identRes.ok) {
      setError(identRes.error);
      return;
    }
    if (!sessRes.ok) {
      setError(sessRes.error);
      return;
    }
    setIdentities(identRes.identities);
    setSessions(sessRes.sessions);
  };

  createEffect(
    () => props.principalId,
    (id) => {
      setNotice(null);
      void loadAll(id);
    },
  );

  const handleDisableIdentity = async (identityId: string) => {
    setBusyIdentityId(identityId);
    setError(null);
    setNotice(null);
    const res = await disableIdentity(identityId, props.fetcher);
    setBusyIdentityId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(
      res.disabled
        ? "認証の手段を無効化しました。"
        : "すでに無効化されているか、対象が見つかりませんでした。",
    );
    const refreshed = await fetchPrincipalIdentities(
      props.principalId,
      props.fetcher,
    );
    if (refreshed.ok) {
      setIdentities(refreshed.identities);
    } else {
      setError(refreshed.error);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setBusySessionId(sessionId);
    setError(null);
    setNotice(null);
    const res = await revokeSession(sessionId, props.fetcher);
    setBusySessionId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(
      res.revoked
        ? "セッションを失効させました。"
        : "すでに失効しているか、対象が見つかりませんでした。",
    );
    const refreshed = await fetchPrincipalSessions(
      props.principalId,
      props.fetcher,
    );
    if (refreshed.ok) {
      setSessions(refreshed.sessions);
    } else {
      setError(refreshed.error);
    }
  };

  return (
    <div class={styles.detailPanel}>
      <div class={styles.sectionHeader}>
        <h3 class={styles.subTitle}>認証の手段とセッションの管理</h3>
        <button
          type="button"
          class={styles.secondaryButton}
          disabled={loading()}
          onClick={() => void loadAll(props.principalId)}
        >
          {loading() ? "読み込み中..." : "再読み込み"}
        </button>
      </div>

      <Show when={error()}>
        {(message) => (
          <div class={styles.alert} role="alert">
            {message()}
          </div>
        )}
      </Show>

      <Show when={notice()}>
        {(message) => (
          <div class={styles.notice} role="status">
            {message()}
          </div>
        )}
      </Show>

      <section>
        <h4 class={styles.subTitle}>認証の手段</h4>
        <div class={styles.tableWrapper}>
          <table class={styles.table}>
            <thead>
              <tr>
                <th class={styles.th}>ID</th>
                <th class={styles.th}>認証手段</th>
                <th class={styles.th}>登録日時</th>
                <th class={styles.th}>状態</th>
                <th class={styles.th}>操作</th>
              </tr>
            </thead>
            <tbody>
              <Show
                when={identities().length > 0}
                fallback={
                  <tr>
                    <td class={styles.td} colspan={5}>
                      {loading()
                        ? "読み込み中..."
                        : "登録されている認証の手段はありません。"}
                    </td>
                  </tr>
                }
              >
                <For each={identities()}>
                  {(identity) => (
                    <tr>
                      <td class={styles.td}>
                        <span class={styles.mono} title={identity.id}>
                          {shortId(identity.id)}
                        </span>
                      </td>
                      <td class={styles.td}>
                        <span class={styles.mono}>{identity.provider}</span>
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
                            {formatTimestamp(identity.disabled_at as number)}）
                          </span>
                        </Show>
                      </td>
                      <td class={styles.td}>
                        <Show
                          when={identity.disabled_at === null}
                          fallback={<span>—</span>}
                        >
                          <button
                            type="button"
                            class={styles.dangerButton}
                            disabled={busyIdentityId() === identity.id}
                            onClick={() =>
                              void handleDisableIdentity(identity.id)
                            }
                          >
                            {busyIdentityId() === identity.id
                              ? "処理中..."
                              : "無効化"}
                          </button>
                        </Show>
                      </td>
                    </tr>
                  )}
                </For>
              </Show>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h4 class={styles.subTitle}>セッション</h4>
        <div class={styles.tableWrapper}>
          <table class={styles.table}>
            <thead>
              <tr>
                <th class={styles.th}>セッション ID</th>
                <th class={styles.th}>サービス</th>
                <th class={styles.th}>手段</th>
                <th class={styles.th}>最終利用</th>
                <th class={styles.th}>有効期限</th>
                <th class={styles.th}>状態</th>
                <th class={styles.th}>操作</th>
              </tr>
            </thead>
            <tbody>
              <Show
                when={sessions().length > 0}
                fallback={
                  <tr>
                    <td class={styles.td} colspan={7}>
                      {loading() ? "読み込み中..." : "セッションはありません。"}
                    </td>
                  </tr>
                }
              >
                <For each={sessions()}>
                  {(session) => {
                    const isExpired = () =>
                      session.revoked_at === null &&
                      session.expires_at * 1000 <= Date.now();
                    return (
                      <tr>
                        <td class={styles.td}>
                          <span class={styles.mono} title={session.id}>
                            {shortId(session.id)}
                          </span>
                        </td>
                        <td class={styles.td}>
                          <span class={styles.mono}>{session.service}</span>
                        </td>
                        <td class={styles.td}>
                          <span class={styles.mono}>{session.amr}</span>
                        </td>
                        <td class={styles.td}>
                          {formatTimestamp(session.last_active_at)}
                        </td>
                        <td class={styles.td}>
                          {formatTimestamp(session.expires_at)}
                        </td>
                        <td class={styles.td}>
                          <Show
                            when={session.revoked_at !== null}
                            fallback={
                              <Show
                                when={isExpired()}
                                fallback={
                                  <span class={styles.statusActive}>有効</span>
                                }
                              >
                                <span class={styles.statusDisabled}>
                                  期限切れ
                                </span>
                              </Show>
                            }
                          >
                            <span class={styles.statusDisabled}>
                              失効済み（
                              {formatTimestamp(session.revoked_at as number)}）
                            </span>
                          </Show>
                        </td>
                        <td class={styles.td}>
                          <Show
                            when={session.revoked_at === null}
                            fallback={<span>—</span>}
                          >
                            <button
                              type="button"
                              class={styles.dangerButton}
                              disabled={busySessionId() === session.id}
                              onClick={() =>
                                void handleRevokeSession(session.id)
                              }
                            >
                              {busySessionId() === session.id
                                ? "処理中..."
                                : "失効"}
                            </button>
                          </Show>
                        </td>
                      </tr>
                    );
                  }}
                </For>
              </Show>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
