import {
  type Component,
  createEffect,
  createSignal,
  For,
  Show,
} from "solid-js";
import * as styles from "../App.css";
import type { AdminIdentity } from "../api/identities";
import { type FetchLike, formatTimestamp } from "../api/principals";
import { DOCUMENT_TYPE_OPTIONS, type DocumentTypeValue } from "../api/recovery";
import { createPrincipalDetailState } from "./principalDetailState";

type PrincipalDetailProps = {
  principalId: string;
  /** API 呼び出しの口（テストで差し替える） */
  fetcher?: FetchLike;
  /** 認証の手段一覧が更新されたときに親へ通知する */
  onIdentitiesUpdated?: (
    principalId: string,
    identities: AdminIdentity[],
  ) => void;
};

const shortId = (id: string): string =>
  id.length > 16 ? `${id.slice(0, 12)}…` : id;

/**
 * 主体の認証の手段一覧と無効化、セッション一覧と失効の操作パネル（次-4d）。
 */
export const PrincipalDetail: Component<PrincipalDetailProps> = (props) => {
  const {
    identities,
    sessions,
    loading,
    error,
    notice,
    busyIdentityId,
    busySessionId,
    busyRecovery,
    issuedRecoveryCode,
    loadAll,
    handleDisableIdentity,
    handleRevokeSession,
    handleIssueRecoveryCode,
    resetNotice,
  } = createPrincipalDetailState({
    getPrincipalId: () => props.principalId,
    getFetcher: () => props.fetcher,
    onIdentitiesUpdated: (principalId, updated) =>
      props.onIdentitiesUpdated?.(principalId, updated),
  });

  const [documentType, setDocumentType] =
    createSignal<DocumentTypeValue>("mynumber_card");

  createEffect(
    () => props.principalId,
    (id) => {
      resetNotice();
      void loadAll(id);
    },
  );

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
                            disabled={
                              loading() || busyIdentityId() === identity.id
                            }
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
                              disabled={
                                loading() || busySessionId() === session.id
                              }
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

      <section>
        <h4 class={styles.subTitle}>対面での本人確認・回復コードの発行</h4>
        <p class={styles.cardDescription}>
          利用者の本人確認書類を確認したうえで、一度限りの回復コードを発行します。
          書類の番号や個人番号（マイナンバー）は入力・記録しないでください。
        </p>
        <div class={styles.searchRow}>
          <label class={styles.fieldGroup}>
            <span class={styles.fieldLabel}>確認した書類の種類</span>
            <select
              class={styles.select}
              value={documentType()}
              onChange={(e) =>
                setDocumentType(e.currentTarget.value as DocumentTypeValue)
              }
              disabled={busyRecovery()}
            >
              <For each={DOCUMENT_TYPE_OPTIONS}>
                {(opt) => <option value={opt.value}>{opt.label}</option>}
              </For>
            </select>
          </label>
          <button
            type="button"
            class={styles.button}
            disabled={loading() || busyRecovery()}
            onClick={() => void handleIssueRecoveryCode(documentType())}
          >
            {busyRecovery() ? "発行中..." : "回復コードを発行する"}
          </button>
        </div>
        <Show when={issuedRecoveryCode()}>
          {(issued) => (
            <div class={styles.notice} role="status">
              <p>
                <strong>回復コード（一度のみ表示）:</strong>{" "}
                <span class={styles.mono}>{issued().code}</span>
              </p>
              <p>有効期限: {formatTimestamp(issued().expires_at)}</p>
            </div>
          )}
        </Show>
      </section>
    </div>
  );
};
