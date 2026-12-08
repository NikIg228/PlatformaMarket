"use client";
import {orderLineQuantityLimit, boundedQuantityInput} from "@marketplace/schemas";

import { CheckmarkCircle24Regular } from "@fluentui/react-icons/svg/checkmark-circle";
import { Add24Regular } from "@fluentui/react-icons/svg/add";
import { Subtract24Regular } from "@fluentui/react-icons/svg/subtract";
import {
  DmButton,
  DmDialog,
  DmFeedback,
  DmField,
  DmInput,
  DmSelect,
  DmTextarea,
  usePermissions,
  LoadingState,
} from "@marketplace/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import styles from "./order-confirmation-panel.module.css";
import {
  confirmationPreview, confirmationQuantity, confirmationSnapshot,
  formatConfirmationMoney, initialConfirmationDraft,
  confirmationLineMinor,
  type ConfirmableOrder, type OrderConfirmationDecision,
} from "./order-confirmation-model";
import { confirmationExceedsStock, confirmationStockWarning, type ConfirmationStocks } from "./order-confirmation-stock";
export type { ConfirmableOrder, OrderConfirmationDecision } from "./order-confirmation-model";

function quantityLabel(value: string | number) {
  return new Intl.NumberFormat("ru-KZ", {
    maximumFractionDigits: 6,
  }).format(Number(value));
}

export function OrderConfirmationPanel({
  order,
  onConfirm,
  available = true,
  loadStock,
  onPropose,
  proposalFields,
  deliveryAmountMinor,
  requireProposal = false,
}: {
  order: ConfirmableOrder;
  onConfirm: (decisions: OrderConfirmationDecision[]) => Promise<string | null>;
  available?: boolean;
  loadStock?: (order: ConfirmableOrder) => Promise<ConfirmationStocks>;
  onPropose?: (decisions: OrderConfirmationDecision[]) => Promise<string | null>;
  proposalFields?: (disabled: boolean) => ReactNode;
  deliveryAmountMinor?: string | null;
  requireProposal?: boolean;
}) {
  const has = usePermissions();
  const [open, setOpen] = useState(false);
  const triggerContainerRef = useRef<HTMLSpanElement>(null);
  const submitLock = useRef(false);
  const [draftOrder, setDraftOrder] = useState(order);
  const [draft, setDraft] = useState(() => initialConfirmationDraft(order));
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [stock, setStock] = useState<ConfirmationStocks>({});
  const [stockLoading, setStockLoading] = useState(false);
  const [stockError, setStockError] = useState(false);
  const [stockRetry, setStockRetry] = useState(0);
  useEffect(() => {
    if (!open || !loadStock) return;
    let active = true;
    let inFlight = false;
    const update = async () => {
      if (inFlight) return;
      inFlight = true;
      setStockLoading(true);
      try { const data = await loadStock(draftOrder); if (active) { setStock(data); setStockError(false); } }
      catch { if (active) setStockError(true); }
      finally { inFlight = false; if (active) setStockLoading(false); }
    };
    void update();
    const timer = window.setInterval(() => void update(), 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [open, loadStock, draftOrder, stockRetry]);

  useEffect(() => {
    // Disabling the submitting button can move focus to body. Restore it inside
    // the dialog after an error so keyboard users can read it and press Escape.
    if (open && submitError && !submitting) errorRef.current?.focus();
  }, [open, submitError, submitting]);

  const preview = useMemo(() => confirmationPreview(draftOrder, draft), [draftOrder, draft]);
  const exceedsStock = confirmationExceedsStock(draftOrder, draft, stock);
  const stale = confirmationSnapshot(draftOrder) !== confirmationSnapshot(order);
  const returnFocus = () => window.requestAnimationFrame(() => {
    const trigger = triggerContainerRef.current?.querySelector("button");
    (trigger ?? document.getElementById(`supplier-order-${order.id}`))?.focus();
  });

  const changeOpen = (nextOpen: boolean) => {
    if (submitLock.current) return;
    setOpen(nextOpen);
    if (!nextOpen) returnFocus();
  };

  const submit = async () => {
    if (submitLock.current || stale || stockLoading || stockError || exceedsStock || !has("order.confirm")) return;
    const decisions: OrderConfirmationDecision[] = [];
    for (const item of draftOrder.items) {
      const acceptedQuantity = confirmationQuantity(draft[item.id]?.acceptedQuantity, item.quantity, item.giftForItemId);
      const requestedQuantity = Number(item.quantity);
      const reason = draft[item.id]?.reason.trim() ?? "";
      if (
        acceptedQuantity === null
      ) {
        setSubmitError("Подтверждённое количество должно быть от нуля до заказанного.");
        return;
      }
      if (acceptedQuantity < requestedQuantity && reason.length < 3) {
        setSubmitError("Укажите причину для каждой позиции с уменьшенным количеством.");
        return;
      }
      if (reason.length > 500) {
        setSubmitError("Причина должна содержать не более 500 символов.");
        return;
      }
      decisions.push({
        itemId: item.id,
        acceptedQuantity,
        ...(reason ? { reason } : {}),
        ...(acceptedQuantity < requestedQuantity ? { reasonCode: draft[item.id]?.reasonCode ?? "OTHER" } : {}),
      });
    }
    submitLock.current = true; setSubmitting(true);
    setSubmitError(null);
    try {
      const error = (preview?.partial || requireProposal) && !preview?.rejected
        ? await (onPropose?.(decisions) ?? Promise.resolve("Изменённый состав нужно отправить клинике как предложение с условиями доставки."))
        : await onConfirm(decisions);
      if (error) {
        setSubmitError(error);
        return;
      }
      setOpen(false);
      returnFocus();
      // Successful decisions remove this panel; the surviving order list owns focus.
    } catch {
      setSubmitError("Не удалось сохранить решение. Черновик сохранён — проверьте соединение и повторите попытку.");
    } finally {
      submitLock.current = false; setSubmitting(false);
    }
  };

  return (
    <>
      {available ? <span ref={triggerContainerRef}>
        <DmButton
          appearance="primary"
          disabled={!has("order.confirm")}
          icon={<CheckmarkCircle24Regular />}
          onClick={() => changeOpen(true)}
        >
          Проверить и подтвердить
        </DmButton>
      </span> : null}
      <DmDialog
        size="wide"
        mobileFullscreen
        open={open}
        onOpenChange={changeOpen}
        title={`Подтверждение заказа ${order.orderNumber}`}
        description="Проверьте количество. Если оно изменилось, укажите причину для клиники."
        footer={<div className={styles.summary} aria-live="polite">
          <span>{preview?.partial ? "Первоначальный итог" : "Итог"}<strong>{formatConfirmationMoney(BigInt(draftOrder.subtotalAmountMinor), draftOrder.currency)}</strong></span>
          {preview?.partial ? <span>Новый итог<strong>{formatConfirmationMoney(preview.total, draftOrder.currency)}</strong><small>Уменьшение на {formatConfirmationMoney(preview.reduction, draftOrder.currency)}</small></span> : null}
          {(preview?.partial || requireProposal || deliveryAmountMinor != null && BigInt(deliveryAmountMinor) > BigInt(0)) && preview && !preview.rejected && onPropose ? <span>С доставкой<strong>{deliveryAmountMinor == null ? "Уточните доставку" : formatConfirmationMoney(preview.total + BigInt(deliveryAmountMinor), draftOrder.currency)}</strong></span> : null}
          {!preview ? <span>Уточните количество</span> : <small>{preview.rejected ? "Все позиции отклоняются" : preview.partial ? "Изменённый состав потребует согласования клиникой" : "Состав и сумма без изменений"}</small>}
          {exceedsStock ? <small role="status">Уменьшите количество позиций с недостаточным остатком</small> : null}
        </div>}
        actions={
          <>
            <DmButton appearance="secondary" disabled={submitting} onClick={() => changeOpen(false)}>
              Отмена
            </DmButton>
            <DmButton appearance="primary" onClick={() => void submit()} disabled={submitting || stale || preview === null || stockLoading || stockError || exceedsStock || !has("order.confirm")}>
              {submitting ? <LoadingState presentation="inline" label="Сохраняем решение…"/> : preview?.rejected ? "Отклонить заказ" : preview?.partial || requireProposal ? "Предложить изменения" : "Подтвердить заказ"}
            </DmButton>
          </>
        }
      >
        <div className={styles.content}>
          {stockLoading && !Object.keys(stock).length ? <LoadingState label="Проверяем наличие…"/> : null}
          {stockError ? <DmFeedback tone="warning" title="Наличие не проверено" description="Не удалось обновить остатки. Введённое количество сохранено." action={<DmButton onClick={() => setStockRetry(value => value + 1)}>Повторить проверку</DmButton>}/> : null}
          {stale ? <DmFeedback tone="warning" title="Заказ обновился" description="Черновик сохранён, но относится к прежней версии заказа. Сверьте данные перед новым решением." alert /> : null}
          {stale ? <DmButton disabled={submitting} onClick={() => { setDraftOrder(order); setDraft(initialConfirmationDraft(order)); setSubmitError(null); }}>Начать заново по актуальному заказу</DmButton> : null}
          <div className={styles.tableHeading} aria-hidden="true"><span>Товар</span><span>Цена</span><span>Заказано</span><span>Наличие</span><span>Подтвердить</span><span>Сумма</span></div>
          <div className={styles.items}>
            {draftOrder.items.map((item) => {
              const accepted = confirmationQuantity(draft[item.id]?.acceptedQuantity, item.quantity, item.giftForItemId);
              const invalid = accepted === null;
              const reduced =
                accepted !== null && accepted < Number(item.quantity);
              const productName = item.offer.productVariant.product.canonicalName;
              const sku = item.offer.supplierSku || item.offer.productVariant.sku;
              const inventory = stockError ? null : stock[item.id];
              const warning = confirmationStockWarning(inventory);
              const setQuantity = (value: string) => { setSubmitError(null); setDraft(current => ({ ...current, [item.id]: { ...current[item.id], acceptedQuantity: boundedQuantityInput(value, current[item.id]?.acceptedQuantity ?? "", item.giftForItemId ? 19 : 10) } })); };
              const stepQuantity = (direction: number) => {
                if (accepted === null) return;
                setQuantity(String(Number(Math.min(orderLineQuantityLimit(item.quantity, item.giftForItemId), Math.max(0, accepted + direction)).toFixed(6))));
              };
              return (
                <section className={styles.item} data-warning={inventory && warning ? true : undefined} key={item.id}>
                  <div className={styles.itemHeading}>
                    <strong>{productName}</strong>
                    <span>{sku ? `Артикул: ${sku}` : "Артикул не указан"}</span>
                    {item.warehouse ? <span>Склад: {item.warehouse.name}</span> : null}
                  </div>
                  <span><span className={styles.mobileLabel}>Цена: </span>{formatConfirmationMoney(BigInt(item.unitPriceMinor), draftOrder.currency)}</span>
                  <span><span className={styles.mobileLabel}>Заказано: </span>{quantityLabel(item.quantity)}</span>
                  <div className={styles.stock}>
                    <span className={styles.mobileLabel}>Наличие</span>
                    {inventory ? <><span>Свободно: {quantityLabel(inventory.free)}</span><span>По этому заказу: {quantityLabel(inventory.reserved)}</span></> : <span>{stockLoading ? "Проверяем…" : "Не проверено"}</span>}
                    {inventory && warning ? <strong>{warning}</strong> : null}
                  </div>
                  <DmField
                    validationState={invalid ? "error" : "none"}
                    validationMessage={
                      invalid
                        ? `Допустимо от 0 до ${quantityLabel(String(orderLineQuantityLimit(item.quantity, item.giftForItemId)))}`
                        : undefined
                    }
                  >
                    <div className={styles.counter}>
                    <DmButton icon={<Subtract24Regular/>} aria-label={`Уменьшить: ${productName}`} disabled={submitting || stale || accepted === null || accepted <= 0} onClick={() => stepQuantity(-1)}/>
                    <DmInput quantity
                      aria-label={`Подтверждаемое количество: ${productName}`}
                      type="number"
                      min={0}
                      max={orderLineQuantityLimit(item.quantity, item.giftForItemId)}
                      step="any"
                      disabled={submitting || stale}
                      value={draft[item.id]?.acceptedQuantity ?? ""}
                      onChange={(_, data) => setQuantity(data.value)}
                    />
                    <DmButton icon={<Add24Regular/>} aria-label={`Увеличить: ${productName}`} disabled={submitting || stale || accepted === null || accepted >= orderLineQuantityLimit(item.quantity, item.giftForItemId)} onClick={() => stepQuantity(1)}/>
                    </div>
                  </DmField>
                  <strong className={styles.lineTotal}><span className={styles.mobileLabel}>Сумма: </span>{accepted === null ? "—" : formatConfirmationMoney(confirmationLineMinor(item.unitPriceMinor, accepted), draftOrder.currency)}</strong>
                  {reduced ? (
                    <DmField label="Категория причины"><DmSelect aria-label={`Категория причины: ${productName}`} disabled={submitting || stale} value={draft[item.id]?.reasonCode ?? "OTHER"} onChange={event => setDraft(current => ({ ...current, [item.id]: { ...current[item.id], reasonCode: event.target.value as "PRICE" | "STOCK" | "OTHER" } }))}>
                      <option value="OTHER">Другая причина</option><option value="STOCK">Недостаточно остатка</option><option value="PRICE">Изменилась цена</option>
                    </DmSelect></DmField>
                  ) : null}
                  {reduced ? (
                    <DmField
                      label="Причина изменения для клиники"
                      required
                      validationState={
                        (draft[item.id]?.reason.trim().length ?? 0) >= 3
                          ? "none"
                          : "error"
                      }
                      validationMessage={
                        (draft[item.id]?.reason.trim().length ?? 0) >= 3
                          ? undefined
                          : "Минимум 3 символа"
                      }
                    >
                      <DmTextarea
                        aria-label={`Причина изменения: ${productName}`}
                        resize="vertical"
                        disabled={submitting || stale}
                        maxLength={500}
                        value={draft[item.id]?.reason ?? ""}
                        onChange={(_, data) => { setSubmitError(null);
                          setDraft((current) => ({
                            ...current,
                            [item.id]: {
                              ...current[item.id],
                              reason: data.value,
                            },
                          })); }
                        }
                      />
                    </DmField>
                  ) : null}
                </section>
              );
            })}
          </div>
          {(preview?.partial || requireProposal) && !preview?.rejected ? <div onChange={()=>setSubmitError(null)}>{proposalFields?.(submitting || stale)}</div> : null}
          {submitError ? (
            <div ref={errorRef} tabIndex={-1} role="group" aria-label="Ошибка подтверждения заказа">
              <DmFeedback
                presentation="inline"
                tone="danger"
                title="Заказ не подтверждён"
                description={submitError}
                alert
              />
            </div>
          ) : null}
        </div>
      </DmDialog>
    </>
  );
}
