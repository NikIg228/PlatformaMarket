"use client";

import { MarketplaceApiClient, MarketplaceApiError, personalCartApi } from "@marketplace/api-client";
import type { PersonalCartAccount } from "@marketplace/schemas";
import { useCallback, useEffect, useState } from "react";

export const personalCartBrowserApi = personalCartApi(new MarketplaceApiClient(process.env.NEXT_PUBLIC_API_URL ?? "/api", {}));

export function personalCartCsrf() {
  const cookie = document.cookie.split(";").map(part => part.trim()).find(part => part.startsWith("mp_csrf="));
  return cookie ? decodeURIComponent(cookie.slice("mp_csrf=".length)) : "";
}

export function usePersonalCartAccount(enabled = true) {
  const [state, setState] = useState<{ account: PersonalCartAccount | null; ready: boolean; error: boolean }>({ account: null, ready: false, error: false });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    if (!enabled || !personalCartCsrf()) {
      setState({ account: null, ready: true, error: false });
      return;
    }
    const controller = new AbortController();
    void personalCartBrowserApi.account(controller.signal).then(account => {
      if (!controller.signal.aborted) setState({ account, ready: true, error: false });
    }).catch(cause => {
      if (!controller.signal.aborted) setState({ account: null, ready: true, error: !(cause instanceof MarketplaceApiError && cause.status === 401) });
    });
    return () => controller.abort();
  }, [enabled, revision]);
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [enabled, refresh]);
  return { ...state, account: enabled ? state.account : null, ready: !enabled || state.ready, refresh };
}
