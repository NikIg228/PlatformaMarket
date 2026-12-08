"use client";
import { useEffect, useState } from "react";
import { emptyCdekDraft, readCdekDraft, writeCdekDraft, type CdekDraft } from "./cdek-sandbox-draft";

export function useCdekDraft(storageKey?: string) {
  const [draft, setDraft] = useState<CdekDraft>(emptyCdekDraft());
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  useEffect(() => {
    let restored: CdekDraft | null = null;
    setStorageFailed(false);
    try { if (storageKey) restored = readCdekDraft(sessionStorage.getItem(storageKey)); }
    catch { setStorageFailed(true); }
    setDraft(restored ?? emptyCdekDraft());
    setReadyKey(storageKey ?? "");
  }, [storageKey]);
  const ready = readyKey === (storageKey ?? "");
  useEffect(() => {
    if (!ready || !storageKey) return;
    try { sessionStorage.setItem(storageKey, writeCdekDraft(draft)); setStorageFailed(false); }
    catch { setStorageFailed(true); }
  }, [draft, ready, storageKey]);
  return { draft, setDraft, ready, storageFailed };
}
