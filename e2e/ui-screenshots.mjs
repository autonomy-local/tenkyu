import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

const ROOT = resolve(import.meta.dirname, "..");
const BASELINE_DIR = join(ROOT, "e2e", "baselines");
const DEFAULT_OUT_DIR = join(ROOT, "e2e", "output");
const VIEWPORT = { width: 390, height: 844 };

// 撮影に使う固定のテスト用入力（公開リポジトリのため、実在のメールアドレスや秘密の値は使わない）
const TEST_EMAIL = "test@example.com";
const TEST_INVALID_EMAIL = "invalid-email";
const TEST_WRONG_CODE = "000000";

const SCREENS = [
  {
    name: "auth-login",
    label: "GET /auth/login（通常）",
  },
  {
    name: "auth-login-error",
    label: "GET /auth/login（メールアドレス形式エラー）",
  },
  {
    name: "auth-code",
    label: "GET /auth/code（通常）",
  },
  {
    name: "auth-code-error",
    label: "GET /auth/code（確認コード不一致エラー）",
  },
];

function parseArgs(argv) {
  let update = process.env.UPDATE_BASELINES === "1";
  let outDir = DEFAULT_OUT_DIR;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--update") {
      update = true;
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { update, outDir };
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("空きポートの取得に失敗しました")));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) return;
    } catch {
      // 起動待ち
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`wrangler dev が ${timeoutMs}ms 以内に起動しませんでした`);
}

function runPnpmExec(args, env = process.env) {
  execFileSync("pnpm", ["exec", ...args], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...env, CI: "true" },
  });
}

function ensureAdminUiBuilt() {
  const distDir = join(ROOT, "admin-ui", "dist");
  if (!existsSync(distDir)) {
    execFileSync("pnpm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
  }
}

/**
 * wrangler 3.x 内蔵の古い workerd が新しい compatibility_flags（webcrypto_modern_algorithms 等）に
 * 未対応なため、node_modules/.pnpm 配下にある最新の workerd バイナリを解決する。
 */
function resolveLatestWorkerdPath() {
  if (process.env.MINIFLARE_WORKERD_PATH) {
    return process.env.MINIFLARE_WORKERD_PATH;
  }
  const pnpmDir = join(ROOT, "node_modules", ".pnpm");
  if (!existsSync(pnpmDir)) return undefined;
  const archSuffix =
    process.platform === "darwin"
      ? `darwin-${process.arch}`
      : `linux-${process.arch === "x64" ? "64" : process.arch}`;
  const prefix = `@cloudflare+workerd-${archSuffix}@`;
  const candidates = readdirSync(pnpmDir)
    .filter((name) => name.startsWith(prefix))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const dir of candidates) {
    const bin = join(
      pnpmDir,
      dir,
      "node_modules",
      "@cloudflare",
      `workerd-${archSuffix}`,
      "bin",
      "workerd",
    );
    if (existsSync(bin)) return bin;
  }
  return undefined;
}

function startWranglerDev(port, persistDir) {
  const workerdPath = resolveLatestWorkerdPath();
  const env = {
    ...process.env,
    CI: "true",
    ...(workerdPath ? { MINIFLARE_WORKERD_PATH: workerdPath } : {}),
  };
  const child = spawn(
    "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      persistDir,
      "--var",
      "MAILER:memory",
      "--var",
      "EMAIL_HASH_KEY:test-screenshot-hash-key-not-secret",
    ],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    },
  );
  let logs = "";
  child.stdout?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  return { child, getLogs: () => logs };
}

async function stopWranglerDev(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((r) => child.once("exit", r)),
    new Promise((r) => setTimeout(r, 5000)),
  ]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
  }
}

async function captureScreens(baseUrl, actualDir) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      locale: "ja-JP",
      timezoneId: "Asia/Tokyo",
      extraHTTPHeaders: {
        "X-Tenkyu-Service": "screenshot-test",
      },
    });
    const page = await context.newPage();

    // 1. GET /auth/login（通常）
    await page.goto(`${baseUrl}/auth/login`, { waitUntil: "networkidle" });
    await page.screenshot({
      path: join(actualDir, "auth-login.png"),
      fullPage: true,
      animations: "disabled",
    });

    // 2. GET /auth/login（エラー：HTML5 検証を無効化してサーバー側のエラー表示を撮る）
    await page.evaluate(() => {
      const form = document.querySelector("form");
      if (form) form.noValidate = true;
    });
    await page.fill("#email", TEST_INVALID_EMAIL);
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/auth/login") && res.status() === 400,
      ),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForSelector('[role="alert"]');
    await page.screenshot({
      path: join(actualDir, "auth-login-error.png"),
      fullPage: true,
      animations: "disabled",
    });

    // 3. コードの入力の画面（通常：テスト用メールアドレスを送信する。POST /auth/login が 200 でこの画面を直に返す）
    await page.goto(`${baseUrl}/auth/login`, { waitUntil: "networkidle" });
    await page.fill("#email", TEST_EMAIL);
    await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes("/auth/login") &&
          res.request().method() === "POST" &&
          res.status() === 200,
      ),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForSelector('form[action="/auth/code"]');
    await page.waitForLoadState("networkidle");
    await page.screenshot({
      path: join(actualDir, "auth-code.png"),
      fullPage: true,
      animations: "disabled",
    });

    // 4. GET /auth/code（エラー：誤った確認コードを送信してエラー表示を撮る）
    await page.fill("#code", TEST_WRONG_CODE);
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/auth/code") && res.status() === 400,
      ),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForSelector('[role="alert"]');
    await page.screenshot({
      path: join(actualDir, "auth-code-error.png"),
      fullPage: true,
      animations: "disabled",
    });
  } finally {
    await browser.close();
  }
}

function padPngToSize(png, width, height) {
  if (png.width === width && png.height === height) return png;
  const padded = new PNG({ width, height, fill: true });
  padded.data.fill(255);
  PNG.bitblt(png, padded, 0, 0, png.width, png.height, 0, 0);
  return padded;
}

function compareWithBaseline(screen, actualDir, diffDir) {
  const actualPath = join(actualDir, `${screen.name}.png`);
  const baselinePath = join(BASELINE_DIR, `${screen.name}.png`);

  if (!existsSync(baselinePath)) {
    return {
      name: screen.name,
      label: screen.label,
      status: "missing_baseline",
      diffPixels: null,
      totalPixels: null,
      diffPercent: null,
      dimensionChanged: false,
      hasDiffImage: false,
    };
  }

  const actualRaw = PNG.sync.read(readFileSync(actualPath));
  const baselineRaw = PNG.sync.read(readFileSync(baselinePath));
  const dimensionChanged =
    actualRaw.width !== baselineRaw.width ||
    actualRaw.height !== baselineRaw.height;

  const width = Math.max(actualRaw.width, baselineRaw.width);
  const height = Math.max(actualRaw.height, baselineRaw.height);
  const actual = padPngToSize(actualRaw, width, height);
  const baseline = padPngToSize(baselineRaw, width, height);
  const diff = new PNG({ width, height });

  const diffPixels = pixelmatch(
    baseline.data,
    actual.data,
    diff.data,
    width,
    height,
    { threshold: 0.1 },
  );
  const totalPixels = width * height;
  const diffPercent = Number(((diffPixels / totalPixels) * 100).toFixed(2));
  const hasDiff = diffPixels > 0 || dimensionChanged;

  if (hasDiff) {
    writeFileSync(join(diffDir, `${screen.name}.png`), PNG.sync.write(diff));
  }

  return {
    name: screen.name,
    label: screen.label,
    status: hasDiff ? "changed" : "matched",
    diffPixels,
    totalPixels,
    diffPercent,
    dimensionChanged,
    hasDiffImage: hasDiff,
  };
}

function formatReportMarkdown(results) {
  const lines = ["| 画面 | 状態 | 差分ピクセル |", "| --- | --- | --- |"];
  for (const r of results) {
    if (r.status === "missing_baseline") {
      lines.push(`| ${r.label} | 基準画像なし | - |`);
    } else if (r.status === "changed") {
      const sizeNote = r.dimensionChanged ? "（サイズ変化あり）" : "";
      lines.push(
        `| ${r.label} | 差分あり${sizeNote} | ${r.diffPixels} px (${r.diffPercent}%) |`,
      );
    } else {
      lines.push(`| ${r.label} | 差分なし | 0 px (0%) |`);
    }
  }
  return lines.join("\n");
}

async function main() {
  const { update, outDir } = parseArgs(process.argv.slice(2));
  const actualDir = join(outDir, "actual");
  const diffDir = join(outDir, "diff");

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(actualDir, { recursive: true });
  mkdirSync(diffDir, { recursive: true });
  mkdirSync(BASELINE_DIR, { recursive: true });

  ensureAdminUiBuilt();

  const persistDir = mkdtempSync(join(tmpdir(), "tenkyu-wrangler-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  runPnpmExec([
    "wrangler",
    "d1",
    "migrations",
    "apply",
    "tenkyu-db",
    "--local",
    "--persist-to",
    persistDir,
  ]);

  const { child, getLogs } = startWranglerDev(port, persistDir);
  try {
    try {
      await waitForServer(baseUrl);
    } catch (err) {
      console.error(getLogs());
      throw err;
    }

    await captureScreens(baseUrl, actualDir);
  } finally {
    await stopWranglerDev(child);
    rmSync(persistDir, { recursive: true, force: true });
  }

  if (update) {
    for (const screen of SCREENS) {
      copyFileSync(
        join(actualDir, `${screen.name}.png`),
        join(BASELINE_DIR, `${screen.name}.png`),
      );
    }
    console.log(`基準画像を更新しました: ${BASELINE_DIR}`);
    return;
  }

  const results = SCREENS.map((screen) =>
    compareWithBaseline(screen, actualDir, diffDir),
  );
  const reportMd = formatReportMarkdown(results);
  writeFileSync(
    join(outDir, "report.json"),
    `${JSON.stringify({ viewport: VIEWPORT, results }, null, 2)}\n`,
  );
  writeFileSync(join(outDir, "report.md"), `${reportMd}\n`);

  console.log(reportMd);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
