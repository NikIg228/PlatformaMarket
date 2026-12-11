"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { MarketplaceApiError } from "@marketplace/api-client";
import { parseOrderQuantity, type PersonalCart, type PersonalCartAccount, type PersonalCartValidation } from "@marketplace/schemas";
import { agentProgramPath, personalCartPath, withWorkspaceReturn } from "@marketplace/schemas/product-navigation";
import { ActionFeedback, DmButton, DmDropdown, DmFeedback, DmField, EmptyState, LoadingState, PageHeader, Section, formatMoney } from "@marketplace/ui";
import { MarketplaceHeader } from "../marketplace-header/marketplace-header";
import { personalCartBrowserApi, personalCartCsrf, usePersonalCartAccount } from "./personal-account";
import { loginUrl } from "../../public-links";
import { PersonalCartItem } from "./cart-item";
import { personalCartCopy, type PersonalCartCopy } from "./copy";
import styles from "./personal-cart.module.css";

function CartContents({ session, t, refreshAccount }: { session: PersonalCartAccount; t: PersonalCartCopy; refreshAccount: () => void }) {
  const api = personalCartBrowserApi;
  const [cart, setCart] = useState<PersonalCart | null>(null);
  const [checked, setChecked] = useState<PersonalCartValidation | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState(false), [needsCheck, setNeedsCheck] = useState(false);
  const alive = useRef(true), lock = useRef(false), revision = useRef(0);
  const heading = useRef<HTMLDivElement>(null);
  const active = useCallback(() => alive.current, []);
  const load = useCallback(async (keepError = false) => {
    const generation = ++revision.current;
    if (!keepError) setError(null);
    try {
      const value = await api.current();
      if (!active() || revision.current !== generation) return;
      if (value && value.ownerUserId !== session.id) { refreshAccount(); return; }
      setCart(value); setChecked(null);
      const validation = value?.items.length ? await api.validate(value.id) : null;
      if (!active() || revision.current !== generation) return;
      setChecked(validation); setNeedsCheck(false);
    } catch (cause) {
      if (cause instanceof MarketplaceApiError && cause.status === 401) refreshAccount();
      if (active() && revision.current === generation) { setError(t.failed); setNeedsCheck(true); }
    } finally { if (active() && revision.current === generation) setLoading(false); }
  }, [api, active, t.failed, session.id, refreshAccount]);
  useEffect(() => {
    alive.current = true; void load();
    const refresh = () => { if (!lock.current && document.visibilityState === "visible") void load(); };
    window.addEventListener("focus", refresh); window.addEventListener("online", refresh);
    return () => { alive.current = false; revision.current++; window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh); };
  }, [load]);
  const discard = (id: string) => setDrafts(previous => { const next = { ...previous }; delete next[id]; return next; });
  const run = async (mutation: (csrf: string) => Promise<PersonalCart>, itemId?: string, removed = false) => {
    if (lock.current || !active()) return;
    lock.current = true; revision.current++; setBusy(true); setError(null); setNotice(false);
    try {
      const value = await mutation(personalCartCsrf());
      if (!active()) return;
      setCart(value); setChecked(null); setNotice(true);
      if (itemId) discard(itemId);
      if (removed) window.requestAnimationFrame(() => heading.current?.focus());
      try {
        const validation = value.items.length ? await api.validate(value.id) : null;
        if (active()) { setChecked(validation); setNeedsCheck(false); }
      } catch { if (active()) { setError(t.failed); setNeedsCheck(true); } }
    } catch (cause) {
      if (!active()) return;
      if (cause instanceof MarketplaceApiError && cause.status === 401) refreshAccount();
      const conflict = cause instanceof MarketplaceApiError && cause.status === 409;
      setError(conflict ? t.conflict : t.unknown); setNeedsCheck(true);
      if (conflict) await load(true);
    } finally { if (active()) { lock.current = false; setBusy(false); } }
  };
  if (loading) return <LoadingState label={t.loading} />;
  const validation = checked?.cartId === cart?.id && checked?.cartVersion === cart?.version ? checked : null;
  return <div className={styles.rows} ref={heading} tabIndex={-1}>
    {error ? <DmFeedback presentation="note" tone="danger" alert title={t.error} description={error}
      action={<DmButton disabled={busy} onClick={() => void load()}>{t.retry}</DmButton>} /> : null}
    {notice ? <ActionFeedback tone="success" description={t.saved} /> : null}
    {Object.entries(drafts).filter(([id]) => cart && !cart.items.some(item => item.id === id)).map(([id, value]) => <DmFeedback key={id} presentation="note" tone="warning"
      title={t.removedDraft} description={value} action={<DmButton onClick={() => discard(id)}>{t.discard}</DmButton>} />)}
    {!cart?.items.length ? !error ? <Section><EmptyState title={t.empty} description={t.emptyText} action={<DmButton as="a" href="/catalog" appearance="primary">{t.catalog}</DmButton>} /></Section> : null : <>
      {cart.items.map(item => <PersonalCartItem key={item.id} item={item} checked={validation?.items.find(value => value.cartItemId === item.id)}
        draft={drafts[item.id]} busy={busy || needsCheck} t={t} onDraft={value => setDrafts(previous => ({ ...previous, [item.id]: value }))}
        onSave={() => {
          const quantity = parseOrderQuantity(drafts[item.id] ?? item.snapshot.quantity);
          if (quantity !== null) void run(csrf => api.update(cart.id, item.id, { expectedAccountId: session.id, expectedVersion: cart.version, quantity }, csrf), item.id);
        }}
        onRemove={() => void run(csrf => api.remove(cart.id, item.id, { expectedAccountId: session.id, expectedVersion: cart.version }, csrf), item.id, true)}
        onAccept={() => {
          const current = validation?.items.find(value => value.cartItemId === item.id)?.current;
          if (current) void run(csrf => api.reprice(cart.id, { expectedAccountId: session.id, expectedVersion: cart.version, acceptedItems: [{ cartItemId: item.id, snapshot: current }] }, csrf));
        }} />)}
      <Section><div className={styles.summary}><span>{t.total}</span><strong className={styles.amount}>{formatMoney(cart.totalAmountMinor, cart.currency)}</strong></div></Section>
    </>}
  </div>;
}

export default function PersonalCartPage() {
  const personal = usePersonalCartAccount();
  const router = useRouter(); const search = useSearchParams();
  const locale = search.get("lang") === "kk" ? "kk" : "ru";
  const t = personalCartCopy[locale];
  const loginHref = withWorkspaceReturn(loginUrl, `${personalCartPath}?lang=${locale}`);
  return <><MarketplaceHeader showCity={false} /><main className={styles.page} lang={locale}>
    <PageHeader title={t.title} actions={<div className={styles.actions}>
      <div className={styles.language}><DmField label={t.language}><DmDropdown aria-label={t.language} value={locale} onChange={(_, data) => router.replace(`${personalCartPath}?lang=${data.value === "kk" ? "kk" : "ru"}`)}>
        <option value="ru">Русский</option><option value="kk">Қазақша</option>
      </DmDropdown></DmField></div><DmButton as="a" href="/catalog">{t.catalog}</DmButton>
      {personal.account ? <DmButton as="a" href={agentProgramPath}>{t.agent}</DmButton> : null}
    </div>} />
    <DmFeedback presentation="note" tone="info" title={t.scopeTitle} description={t.scope} />
    {!personal.ready ? <LoadingState label={t.loading} /> : personal.account ? <>
      <p className={styles.text}>{t.buyer} {personal.account.displayName}</p>
      <CartContents key={personal.account.sessionId} session={personal.account} t={t} refreshAccount={personal.refresh} />
    </> : personal.error ? <DmFeedback presentation="note" tone="danger" alert title={t.error} description={t.failed}
      action={<DmButton onClick={personal.refresh}>{t.retry}</DmButton>} /> : <Section><EmptyState title={t.loginTitle} description={t.loginText}
      action={<DmButton as="a" appearance="primary" href={loginHref}>{t.login}</DmButton>} /></Section>}
  </main></>;
}
