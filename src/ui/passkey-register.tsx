import { classes } from "./generated/styles";
import { Layout } from "./layout";

type PasskeyRegisterPageProps = {
  /** 登録後に戻る先（sanitizeReturnTo を通した値）。省略時はパスキー一覧へ */
  returnTo?: string;
};

const PASSKEY_REGISTER_SCRIPT = `
const toBase64Url = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (value) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const toCreationOptions = (options) => ({
  ...options,
  challenge: fromBase64Url(options.challenge),
  user: {
    ...options.user,
    id: fromBase64Url(options.user.id),
  },
  excludeCredentials: options.excludeCredentials?.map((cred) => ({
    ...cred,
    id: fromBase64Url(cred.id),
  })),
});

const serializeAttestation = (credential) => {
  const response = credential.response;
  return {
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      attestationObject: toBase64Url(response.attestationObject),
      transports: typeof response.getTransports === "function" ? response.getTransports() : undefined,
    },
  };
};

const root = document.getElementById("passkey-register");
const button = document.getElementById("passkey-register-button");
const nameInput = document.getElementById("passkey-name");
const statusEl = document.getElementById("passkey-register-status");
const errorEl = document.getElementById("passkey-register-error");
const nextLinkEl = document.getElementById("passkey-register-next");

if (root && button && statusEl && errorEl) {
  if (typeof window.PublicKeyCredential === "undefined") {
    errorEl.textContent = "このブラウザーまたは端末ではパスキーを登録できません。";
    errorEl.hidden = false;
    button.disabled = true;
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    statusEl.hidden = true;
    errorEl.hidden = true;
    try {
      const optionsRes = await fetch("/auth/passkeys/register/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (!optionsRes.ok) {
        errorEl.textContent = "パスキーの登録を始められませんでした。時間をおいてもう一度お試しください。";
        errorEl.hidden = false;
        return;
      }
      const options = await optionsRes.json();
      const credential = await navigator.credentials.create({
        publicKey: toCreationOptions(options),
      });
      if (!(credential instanceof PublicKeyCredential)) {
        errorEl.textContent = "パスキーを作成できませんでした。もう一度お試しください。";
        errorEl.hidden = false;
        return;
      }
      const rawName = nameInput instanceof HTMLInputElement ? nameInput.value : "";
      const verifyRes = await fetch("/auth/passkeys/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          response: serializeAttestation(credential),
          name: rawName,
        }),
      });
      if (!verifyRes.ok) {
        const body = await verifyRes.json().catch(() => ({}));
        errorEl.textContent =
          body.error === "already_registered"
            ? "この端末のパスキーはすでに登録されています。"
            : "パスキーを登録できませんでした。もう一度お試しください。";
        errorEl.hidden = false;
        return;
      }
      statusEl.textContent = "新しいパスキーを登録しました。次回からこのパスキーでログインできます。";
      statusEl.hidden = false;
      if (nextLinkEl) {
        nextLinkEl.hidden = false;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        errorEl.textContent = "パスキーの操作が取り消されました。もう一度お試しください。";
      } else {
        errorEl.textContent = "パスキーの登録に失敗しました。もう一度お試しください。";
      }
      errorEl.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
}
`.trim();

/**
 * 新しいパスキーを登録する画面（GET /auth/passkeys/register）。
 * 端末をなくして6桁のコードでログインしたあとなどに案内する。
 */
export const PasskeyRegisterPage = ({ returnTo }: PasskeyRegisterPageProps) => {
  const nextHref = returnTo && returnTo !== "/" ? returnTo : "/auth/passkeys";
  const nextLabel =
    returnTo && returnTo !== "/" ? "元のページへ戻る" : "パスキーの一覧を見る";

  return (
    <Layout title="新しいパスキーの登録">
      <h1 class={classes.heading}>新しいパスキーの登録</h1>
      <p class={classes.lead}>
        この端末で使える新しいパスキーを登録します。次回からは登録したパスキーでログインできます。
      </p>
      <div id="passkey-register" class={classes.passkeySection}>
        <div class={classes.field}>
          <label class={classes.label} for="passkey-name">
            パスキーの名前（任意）
          </label>
          <input
            class={classes.input}
            id="passkey-name"
            name="name"
            type="text"
            placeholder="例: 新しいスマートフォン"
          />
        </div>
        <button
          id="passkey-register-button"
          class={classes.button}
          type="button"
        >
          この端末のパスキーを登録する
        </button>
        <p
          id="passkey-register-status"
          class={classes.lead}
          role="status"
          hidden
        />
        <p
          id="passkey-register-error"
          class={classes.alert}
          role="alert"
          hidden
        />
        <p id="passkey-register-next" class={classes.lead} hidden>
          <a href={nextHref}>{nextLabel}</a>
        </p>
      </div>
      <p class={classes.lead}>
        <a href="/auth/passkeys">パスキーの管理へ</a>
        {returnTo && returnTo !== "/" && (
          <>
            {" / "}
            <a href={returnTo}>登録せずに戻る</a>
          </>
        )}
      </p>
      <script
        type="module"
        dangerouslySetInnerHTML={{ __html: PASSKEY_REGISTER_SCRIPT }}
      />
    </Layout>
  );
};
