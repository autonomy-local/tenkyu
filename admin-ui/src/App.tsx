import type { Component } from "solid-js";
import * as styles from "./App.css";
import { PrincipalSearch } from "./components/PrincipalSearch";
import { lightTheme } from "./styles/theme.css";

export const App: Component = () => {
  return (
    <div class={`${lightTheme} ${styles.layout}`}>
      <header class={styles.header}>
        <h1 class={styles.title}>Tenkyu 管理画面</h1>
        <span class={styles.badge}>v0.0.1</span>
      </header>
      <main class={styles.main}>
        <PrincipalSearch />
      </main>
    </div>
  );
};
