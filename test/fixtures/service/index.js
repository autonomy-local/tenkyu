// テスト用の仮のサービス（engawa や Bunko の代わり）。Service Binding（TENKYU）で Tenkyu を呼ぶ。
// vitest.config.ts の miniflare.workers で、ビルドせずにそのまま読み込む。
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/tenkyu/healthz") {
      // Service Binding の URL のホストは使われない。パスだけが Tenkyu に届く
      const response = await env.TENKYU.fetch(
        "https://tenkyu.internal/healthz",
      );
      return new Response(await response.text(), { status: response.status });
    }
    if (url.pathname.startsWith("/tenkyu/admin/")) {
      // 利用者向けの入口から管理の口を呼んでみる（届かないことを確かめる）
      const response = await env.TENKYU.fetch(
        `https://tenkyu.internal${url.pathname.slice("/tenkyu".length)}`,
      );
      return new Response(await response.text(), { status: response.status });
    }
    if (
      request.method === "POST" &&
      (url.pathname === "/check" || url.pathname === "/logout")
    ) {
      // 利用者が出したトークン（Authorization: Bearer）を、Tenkyu の検証・ログアウトの口に問い合わせる
      const auth = request.headers.get("Authorization") ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const path = url.pathname === "/check" ? "verify" : "logout";
      const response = await env.TENKYU.fetch(
        `https://tenkyu.internal/sessions/${path}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, service: "fixture" }),
        },
      );
      return new Response(await response.text(), {
        status: response.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};
