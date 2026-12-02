import { type Component, createSignal, For, Show } from "solid-js";
import * as styles from "../App.css";
import {
  type DisplayEvent,
  EVENT_TYPE_OPTIONS,
  type EventsFilter,
  fetchEvents,
  toDisplayEvent,
} from "../api/events";
import type { FetchLike } from "../api/principals";

type EventsViewerProps = {
  /** 記録取得の口（テストで差し替える） */
  fetcher?: FetchLike;
};

/**
 * 認証の記録と運営者の操作の記録の画面（次-5b）。
 * 主体・期間・種類（運営者の操作を含む）・結果で絞り込み、カーソルで続きを読み込む。
 */
export const EventsViewer: Component<EventsViewerProps> = (props) => {
  const [sub, setSub] = createSignal("");
  const [eventType, setEventType] = createSignal("");
  const [result, setResult] = createSignal("");
  const [from, setFrom] = createSignal("");
  const [to, setTo] = createSignal("");
  const [appliedFilter, setAppliedFilter] = createSignal<EventsFilter>({});
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [rows, setRows] = createSignal<DisplayEvent[]>([]);
  const [nextCursor, setNextCursor] = createSignal<string | null>(null);

  const loadEvents = async (cursor?: string) => {
    setLoading(true);
    setError(null);
    const filter: EventsFilter = cursor
      ? { ...appliedFilter(), cursor }
      : {
          sub: sub(),
          eventType: eventType(),
          result: result(),
          from: from(),
          to: to(),
        };
    if (!cursor) {
      setAppliedFilter(filter);
    }
    const res = await fetchEvents(filter, props.fetcher);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      if (!cursor) {
        setRows([]);
        setNextCursor(null);
      }
      return;
    }
    const mapped = res.events.map(toDisplayEvent);
    setRows(cursor ? [...rows(), ...mapped] : mapped);
    setNextCursor(res.nextCursor);
  };

  void loadEvents();

  const handleSubmit = (event: Event) => {
    event.preventDefault();
    void loadEvents();
  };

  const handleReset = () => {
    setSub("");
    setEventType("");
    setResult("");
    setFrom("");
    setTo("");
    void loadEvents();
  };

  return (
    <div class={styles.card}>
      <h2 class={styles.cardTitle}>認証・操作の記録</h2>
      <p class={styles.cardDescription}>
        主体・期間・種類（運営者の操作を含む）・結果で記録を絞り込みます。メールアドレスやコードなどの入力値は記録されません。
      </p>

      <form class={styles.form} onSubmit={handleSubmit}>
        <div class={styles.filterGrid}>
          <label class={styles.fieldGroup}>
            <span class={styles.fieldLabel}>主体 ID (sub)</span>
            <input
              class={styles.filterInput}
              type="text"
              value={sub()}
              onInput={(e) => setSub(e.currentTarget.value)}
              placeholder="例: p-1"
            />
          </label>

          <label class={styles.fieldGroup}>
            <span class={styles.fieldLabel}>種類</span>
            <select
              class={styles.select}
              value={eventType()}
              onChange={(e) => setEventType(e.currentTarget.value)}
            >
              <For each={EVENT_TYPE_OPTIONS}>
                {(opt) => <option value={opt.value}>{opt.label}</option>}
              </For>
            </select>
          </label>

          <label class={styles.fieldGroup}>
            <span class={styles.fieldLabel}>結果</span>
            <select
              class={styles.select}
              value={result()}
              onChange={(e) => setResult(e.currentTarget.value)}
            >
              <option value="">すべて</option>
              <option value="success">成功 (success)</option>
              <option value="failure">失敗 (failure)</option>
            </select>
          </label>

          <label class={styles.fieldGroup}>
            <span class={styles.fieldLabel}>開始日時（日本時間）</span>
            <input
              class={styles.filterInput}
              type="datetime-local"
              value={from()}
              onInput={(e) => setFrom(e.currentTarget.value)}
            />
          </label>

          <label class={styles.fieldGroup}>
            <span class={styles.fieldLabel}>終了日時（日本時間）</span>
            <input
              class={styles.filterInput}
              type="datetime-local"
              value={to()}
              onInput={(e) => setTo(e.currentTarget.value)}
            />
          </label>
        </div>

        <div class={styles.searchRow}>
          <button class={styles.button} type="submit" disabled={loading()}>
            {loading() ? "読み込み中..." : "絞り込む"}
          </button>
          <button
            class={styles.secondaryButton}
            type="button"
            disabled={loading()}
            onClick={() => {
              setEventType("admin_action");
              void loadEvents();
            }}
          >
            運営者の操作のみ
          </button>
          <button
            class={styles.secondaryButton}
            type="button"
            disabled={loading()}
            onClick={handleReset}
          >
            条件をクリア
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

      <div class={styles.resultSection}>
        <Show
          when={rows().length > 0}
          fallback={
            <Show when={!loading() && !error()}>
              <p class={styles.cardDescription}>
                条件に一致する記録はありません。
              </p>
            </Show>
          }
        >
          <div class={styles.tableWrapper}>
            <table class={styles.table}>
              <thead>
                <tr>
                  <th class={styles.th}>発生日時</th>
                  <th class={styles.th}>種類</th>
                  <th class={styles.th}>主体 ID</th>
                  <th class={styles.th}>サービス</th>
                  <th class={styles.th}>手段</th>
                  <th class={styles.th}>結果</th>
                </tr>
              </thead>
              <tbody>
                <For each={rows()}>
                  {(row) => (
                    <tr>
                      <td class={styles.td}>{row.occurredAt}</td>
                      <td class={styles.td}>
                        <span class={styles.mono}>{row.eventType}</span>
                      </td>
                      <td class={styles.td}>
                        <span class={styles.mono}>{row.sub}</span>
                      </td>
                      <td class={styles.td}>{row.service}</td>
                      <td class={styles.td}>{row.amr}</td>
                      <td class={styles.td}>
                        <span
                          class={
                            row.result === "success"
                              ? styles.statusActive
                              : styles.statusDisabled
                          }
                        >
                          {row.result}
                        </span>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={nextCursor()}>
            {(cursor) => (
              <div class={styles.searchRow}>
                <button
                  class={styles.secondaryButton}
                  type="button"
                  disabled={loading()}
                  onClick={() => void loadEvents(cursor())}
                >
                  {loading() ? "読み込み中..." : "さらに読み込む"}
                </button>
              </div>
            )}
          </Show>
        </Show>
      </div>
    </div>
  );
};
