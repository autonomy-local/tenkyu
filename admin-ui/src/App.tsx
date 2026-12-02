import {
  type Component,
  createSignal,
  Match,
  onCleanup,
  Switch,
} from "solid-js";
import * as styles from "./App.css";
import { EventsViewer } from "./components/EventsViewer";
import { PrincipalSearch } from "./components/PrincipalSearch";
import { lightTheme } from "./styles/theme.css";

type Tab = "principals" | "events";

const initialTab = (): Tab =>
  typeof window !== "undefined" && window.location.hash === "#events"
    ? "events"
    : "principals";

export const App: Component = () => {
  const [tab, setTab] = createSignal<Tab>(initialTab());

  if (typeof window !== "undefined") {
    const onHashChange = () => {
      setTab(initialTab());
    };
    window.addEventListener("hashchange", onHashChange);
    onCleanup(() => window.removeEventListener("hashchange", onHashChange));
  }

  const selectTab = (next: Tab) => {
    setTab(next);
    if (typeof window !== "undefined") {
      window.location.hash = next === "events" ? "#events" : "";
    }
  };

  return (
    <div class={`${lightTheme} ${styles.layout}`}>
      <header class={styles.header}>
        <h1 class={styles.title}>Tenkyu 管理画面</h1>
        <span class={styles.badge}>v0.0.1</span>
      </header>
      <main class={styles.main}>
        <nav class={styles.nav} aria-label="管理メニュー">
          <button
            type="button"
            class={
              tab() === "principals" ? styles.navButtonActive : styles.navButton
            }
            onClick={() => selectTab("principals")}
          >
            主体の検索
          </button>
          <button
            type="button"
            class={
              tab() === "events" ? styles.navButtonActive : styles.navButton
            }
            onClick={() => selectTab("events")}
          >
            認証・操作の記録
          </button>
        </nav>

        <Switch>
          <Match when={tab() === "principals"}>
            <PrincipalSearch />
          </Match>
          <Match when={tab() === "events"}>
            <EventsViewer />
          </Match>
        </Switch>
      </main>
    </div>
  );
};
