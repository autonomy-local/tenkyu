import { createSignal } from "solid-js";
import {
  type AdminIdentity,
  disableIdentity,
  fetchPrincipalIdentities,
} from "../api/identities";
import type { FetchLike } from "../api/principals";
import {
  fetchPrincipalSessions,
  type PrincipalSession,
  revokeSession,
} from "../api/sessions";

export type PrincipalDetailStateOptions = {
  getPrincipalId: () => string;
  getFetcher?: () => FetchLike | undefined;
  onIdentitiesUpdated?: (
    principalId: string,
    identities: AdminIdentity[],
  ) => void;
};

/**
 * PrincipalDetail の状態管理と操作ハンドラ。
 * 非同期取得の世代番号を管理し、古い応答で最新の一覧が上書きされるのを防ぐ。
 */
export const createPrincipalDetailState = (
  options: PrincipalDetailStateOptions,
) => {
  const [identities, setIdentities] = createSignal<AdminIdentity[]>([]);
  const [sessions, setSessions] = createSignal<PrincipalSession[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [busyIdentityId, setBusyIdentityId] = createSignal<string | null>(null);
  const [busySessionId, setBusySessionId] = createSignal<string | null>(null);

  let loadGeneration = 0;
  let identitiesGeneration = 0;
  let sessionsGeneration = 0;

  const loadAll = async (principalId: string) => {
    const currentLoadGen = ++loadGeneration;
    const currentIdentGen = ++identitiesGeneration;
    const currentSessGen = ++sessionsGeneration;
    const fetcher = options.getFetcher?.();

    setLoading(true);
    setError(null);

    const [identRes, sessRes] = await Promise.all([
      fetchPrincipalIdentities(principalId, fetcher),
      fetchPrincipalSessions(principalId, fetcher),
    ]);

    if (currentLoadGen === loadGeneration) {
      setLoading(false);
    }

    const errors: string[] = [];
    if (currentIdentGen === identitiesGeneration) {
      if (identRes.ok) {
        setIdentities(identRes.identities);
        options.onIdentitiesUpdated?.(principalId, identRes.identities);
      } else {
        errors.push(identRes.error);
      }
    }

    if (currentSessGen === sessionsGeneration) {
      if (sessRes.ok) {
        setSessions(sessRes.sessions);
      } else {
        errors.push(sessRes.error);
      }
    }

    if (errors.length > 0 && currentLoadGen === loadGeneration) {
      setError(errors.join(" / "));
    }
  };

  const handleDisableIdentity = async (identityId: string) => {
    const principalId = options.getPrincipalId();
    const fetcher = options.getFetcher?.();

    setBusyIdentityId(identityId);
    setError(null);
    setNotice(null);

    const res = await disableIdentity(identityId, fetcher);
    setBusyIdentityId(null);

    if (options.getPrincipalId() !== principalId) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }

    setNotice(
      res.disabled
        ? "認証の手段を無効化しました。"
        : "すでに無効化されているか、対象が見つかりませんでした。",
    );

    const currentIdentGen = ++identitiesGeneration;
    const refreshed = await fetchPrincipalIdentities(principalId, fetcher);
    if (currentIdentGen !== identitiesGeneration) return;

    if (refreshed.ok) {
      setIdentities(refreshed.identities);
      options.onIdentitiesUpdated?.(principalId, refreshed.identities);
    } else {
      setError(refreshed.error);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    const principalId = options.getPrincipalId();
    const fetcher = options.getFetcher?.();

    setBusySessionId(sessionId);
    setError(null);
    setNotice(null);

    const res = await revokeSession(sessionId, fetcher);
    setBusySessionId(null);

    if (options.getPrincipalId() !== principalId) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }

    setNotice(
      res.revoked
        ? "セッションを失効させました。"
        : "すでに失効しているか、対象が見つかりませんでした。",
    );

    const currentSessGen = ++sessionsGeneration;
    const refreshed = await fetchPrincipalSessions(principalId, fetcher);
    if (currentSessGen !== sessionsGeneration) return;

    if (refreshed.ok) {
      setSessions(refreshed.sessions);
    } else {
      setError(refreshed.error);
    }
  };

  const resetNotice = () => setNotice(null);

  return {
    identities,
    sessions,
    loading,
    error,
    notice,
    busyIdentityId,
    busySessionId,
    loadAll,
    handleDisableIdentity,
    handleRevokeSession,
    resetNotice,
  };
};
