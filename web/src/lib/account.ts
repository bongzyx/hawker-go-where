import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_SETTINGS, MAX_FAVOURITES, publicSettings, type PublicSettings } from "../../shared/settings";
import type { Me } from "../../shared/types";
import { api, ApiError, post, put } from "./api";

export type AccountStatus = "loading" | "signed-out" | "ready" | "error";

/**
 * The signed-in Telegram user (if any), their alert settings, and the public
 * alert options. Inside Telegram the user is always known; on the web they
 * sign in with the Telegram Login Widget, which leaves a session cookie.
 */
export function useAccount() {
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<AccountStatus>("loading");
  const [reason, setReason] = useState<string | null>(null);
  const [settings, setSettings] = useState<PublicSettings>(() => publicSettings(DEFAULT_SETTINGS));

  const refresh = useCallback(async () => {
    try {
      const next = await api<Me>("/api/me");
      setMe(next);
      setStatus("ready");
      setReason(null);
    } catch (e) {
      setMe(null);
      const err = e instanceof ApiError ? e : new ApiError(0, "Network error");
      setStatus(err.status === 401 ? "signed-out" : "error");
      setReason(err.message);
    }
  }, []);

  const refreshSettings = useCallback(() => {
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PublicSettings>) : null))
      .then((s) => s && setSettings(s))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void refresh();
    refreshSettings();
  }, [refresh, refreshSettings]);

  const signIn = useCallback(
    async (widgetUser: Record<string, unknown>) => {
      await post("/api/auth/telegram", widgetUser);
      await refresh();
    },
    [refresh],
  );

  const signOut = useCallback(async () => {
    await post("/api/auth/logout").catch(() => {});
    setMe(null);
    setStatus("signed-out");
  }, []);

  return { me, status, reason, settings, refresh, refreshSettings, setMe, signIn, signOut };
}

export type Account = ReturnType<typeof useAccount>;

/**
 * Keeps the device's favourites and the alerts watch list the same thing.
 * When alerts come on (or the app opens with them on), the two lists are
 * merged; after that every star/unstar is pushed to the server.
 */
export function useFavouriteSync(account: Account, favs: { ids: string[]; replace: (ids: string[]) => void }) {
  const subscriber = account.me?.subscriber ?? null;
  const chatId = subscriber?.chatId ?? null;
  const synced = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const max = MAX_FAVOURITES;
  const setMe = account.setMe;

  // Merge once per sign-in / subscription.
  useEffect(() => {
    if (!subscriber) {
      synced.current = null;
      return;
    }
    if (synced.current !== null) return;
    const merged = [...new Set([...subscriber.favourites, ...favs.ids])];
    synced.current = JSON.stringify(subscriber.favourites);
    favs.replace(merged);
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Push changes, debounced.
  useEffect(() => {
    if (!subscriber || synced.current === null) return;
    const wanted = favs.ids.slice(0, max);
    const key = JSON.stringify(wanted);
    if (key === synced.current) return;
    const t = window.setTimeout(async () => {
      try {
        const { favourites } = await put<{ favourites: string[] }>("/api/me/favourites", { ids: wanted });
        synced.current = JSON.stringify(favourites);
        setError(null);
        setMe((m) => (m && m.subscriber ? { ...m, subscriber: { ...m.subscriber, favourites } } : m));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Couldn't save your favourites");
      }
    }, 500);
    return () => window.clearTimeout(t);
  }, [favs.ids, subscriber, max, setMe]);

  return { error, overLimit: favs.ids.length > max };
}
