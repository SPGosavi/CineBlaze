"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ForYouResponse } from "@cineblaze/shared";
import { useAuthContext } from "./AuthContext";
import api from "@/lib/api";

type ForYouStore =
  | { uid: string; status: "loading" }
  | { uid: string; status: "ready"; data: ForYouResponse }
  | { uid: string; status: "error" };

export type ForYouState = (
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; data: ForYouResponse }
  | { status: "error" }
) & {
  ensureLoaded: () => void;
};

const ForYouContext = createContext<ForYouState | null>(null);

/**
 * Caches the authenticated user's "For you" recommendations at the root
 * provider boundary so navigating away from `/` (e.g. to a media detail page
 * or watchlist) and back does not re-fetch or flash a loading state.
 */
export function ForYouProvider({ children }: { children: React.ReactNode }) {
  const { user, loading: authLoading } = useAuthContext();
  const uid = user?.uid ?? null;

  const [store, setStore] = useState<ForYouStore | null>(null);
  const storeRef = useRef<ForYouStore | null>(null);
  const currentUidRef = useRef<string | null>(uid);
  const inFlightRef = useRef<{ uid: string; seq: number } | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    storeRef.current = store;
  }, [store]);

  useEffect(() => {
    currentUidRef.current = uid;
    if (inFlightRef.current && inFlightRef.current.uid !== uid) {
      inFlightRef.current = null;
    }
  }, [uid]);

  const ensureLoaded = useCallback(() => {
    if (authLoading || !uid) return;

    const current = storeRef.current;
    if (
      current &&
      current.uid === uid &&
      (current.status === "ready" || current.status === "loading")
    ) {
      return;
    }
    if (inFlightRef.current?.uid === uid) return;

    const seq = ++requestSeqRef.current;
    inFlightRef.current = { uid, seq };
    const nextLoading: ForYouStore = { uid, status: "loading" };
    storeRef.current = nextLoading;
    setStore(nextLoading);

    void api
      .get<ForYouResponse>("/for-you", { params: { count: 10 } })
      .then((res) => {
        if (
          currentUidRef.current !== uid ||
          inFlightRef.current?.uid !== uid ||
          inFlightRef.current?.seq !== seq
        ) {
          return;
        }
        inFlightRef.current = null;
        const nextReady: ForYouStore = {
          uid,
          status: "ready",
          data: res.data,
        };
        storeRef.current = nextReady;
        setStore(nextReady);
      })
      .catch(() => {
        if (
          currentUidRef.current !== uid ||
          inFlightRef.current?.uid !== uid ||
          inFlightRef.current?.seq !== seq
        ) {
          return;
        }
        inFlightRef.current = null;
        const nextError: ForYouStore = { uid, status: "error" };
        storeRef.current = nextError;
        setStore(nextError);
      });
  }, [authLoading, uid]);

  const value = useMemo<ForYouState>(() => {
    const active =
      uid !== null && store !== null && store.uid === uid ? store : null;

    if (!active) {
      return { status: "idle", ensureLoaded };
    }
    if (active.status === "ready") {
      return { status: "ready", data: active.data, ensureLoaded };
    }
    if (active.status === "error") {
      return { status: "error", ensureLoaded };
    }
    return { status: "loading", ensureLoaded };
  }, [uid, store, ensureLoaded]);

  return (
    <ForYouContext.Provider value={value}>{children}</ForYouContext.Provider>
  );
}

/** Reads cached "For you" state. Must be called beneath a ForYouProvider. */
export function useForYouContext(): ForYouState {
  const context = useContext(ForYouContext);
  if (!context) {
    throw new Error("useForYouContext must be used within a ForYouProvider");
  }
  return context;
}
