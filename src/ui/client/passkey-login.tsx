import { render } from "@solidjs/web";
import { createSignal, Show } from "solid-js";

type PasskeyLoginProps = {
  returnTo: string;
  buttonClass: string;
  sectionClass: string;
  dividerClass: string;
  errorClass: string;
};

const toBase64Url = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

type PublicKeyOptionsPayload = {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: Array<{
    id: string;
    type: PublicKeyCredentialType;
    transports?: AuthenticatorTransport[];
  }>;
};

const toRequestOptions = (
  options: PublicKeyOptionsPayload,
): PublicKeyCredentialRequestOptions => ({
  challenge: fromBase64Url(options.challenge),
  rpId: options.rpId,
  timeout: options.timeout,
  userVerification: options.userVerification,
  allowCredentials: options.allowCredentials?.map((cred) => ({
    ...cred,
    id: fromBase64Url(cred.id),
  })),
});

const serializeAssertion = (credential: PublicKeyCredential) => {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(response.authenticatorData),
      signature: toBase64Url(response.signature),
      userHandle: response.userHandle
        ? toBase64Url(response.userHandle)
        : undefined,
    },
  };
};

export const PasskeyLoginButton = (props: PasskeyLoginProps) => {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const handleClick = async () => {
    setBusy(true);
    setError(null);
    try {
      const optionsRes = await fetch("/auth/passkey/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (!optionsRes.ok) {
        setError(
          "パスキーでのログインを始められませんでした。下のメールのコードをお使いください。",
        );
        return;
      }
      const options = (await optionsRes.json()) as PublicKeyOptionsPayload;
      const credential = await navigator.credentials.get({
        publicKey: toRequestOptions(options),
      });
      if (!(credential instanceof PublicKeyCredential)) {
        setError(
          "パスキーの確認ができませんでした。下のメールのコードをお使いください。",
        );
        return;
      }
      const verifyRes = await fetch("/auth/passkey/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          response: serializeAssertion(credential),
          returnTo: props.returnTo || undefined,
        }),
      });
      if (!verifyRes.ok) {
        setError(
          "パスキーでログインできませんでした。もう一度試すか、下のメールのコードをお使いください。",
        );
        return;
      }
      const result = (await verifyRes.json()) as { redirectTo?: string };
      window.location.assign(result.redirectTo || props.returnTo || "/");
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setError(
          "パスキーの操作が取り消されました。もう一度試すか、下のメールのコードをお使いください。",
        );
      } else {
        setError(
          "パスキーでのログインに失敗しました。下のメールのコードをお使いください。",
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class={props.sectionClass}>
      <button
        type="button"
        class={props.buttonClass}
        disabled={busy()}
        onClick={handleClick}
      >
        {busy() ? "パスキーを確認しています…" : "パスキーでログイン"}
      </button>
      <Show when={error()}>
        {(message) => (
          <p class={props.errorClass} role="alert">
            {message()}
          </p>
        )}
      </Show>
      <div class={props.dividerClass} aria-hidden="true">
        または
      </div>
    </div>
  );
};

export const mountPasskeyLogin = () => {
  if (
    typeof window === "undefined" ||
    typeof window.PublicKeyCredential !== "function" ||
    !navigator.credentials?.get
  ) {
    return;
  }
  const container = document.getElementById("passkey-login");
  if (!container) return;

  render(
    () => (
      <PasskeyLoginButton
        returnTo={container.dataset.returnTo ?? ""}
        buttonClass={container.dataset.buttonClass ?? ""}
        sectionClass={container.dataset.sectionClass ?? ""}
        dividerClass={container.dataset.dividerClass ?? ""}
        errorClass={container.dataset.errorClass ?? ""}
      />
    ),
    container,
  );
};

mountPasskeyLogin();
