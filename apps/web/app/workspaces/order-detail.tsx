"use client";
import { useParams, useSearchParams } from "next/navigation";
import { DmButton, OrderWorkflowWorkspace, PermissionFields } from "@marketplace/ui";
import { OrderConfirmationPanel } from "../../../supplier-web/app/order-confirmation-panel";
import {
  ShipmentPanel,
  type ShipmentOrder,
} from "../../../supplier-web/app/shipment-panel";
import { useWorkspace } from "./workspace";
import styles from "./workspace.module.css";
import { frontendFeatures } from "@marketplace/api-client";
import { OrderReview } from "./order-review";
import { PermissionBoundary } from "./permission-boundary";
import { OrderResponseDeadline } from "./order-response-deadline";
import { CdekSandboxPanel } from "./cdek-sandbox-panel";
import { cdekDraftKey } from "./cdek-sandbox-draft";

export default function OrderDetail() {
  const { id } = useParams<{ id: string }>();
  const locale = useSearchParams().get("lang") === "kk" ? "kk" : "ru";
  const { api, role, organizationId, session } = useWorkspace();
  return (
    <div id={`supplier-order-${id}`} tabIndex={-1} className={`${styles.stack} ${styles.order}`}>
      <OrderWorkflowWorkspace hideHeading locale={locale}
        conversation={<PermissionFields required={["support.ticket.view"]}><DmButton as="a" href={`/${role}/messages?contextType=ORDER&contextId=${id}`}>Переписка по заказу</DmButton></PermissionFields>}
        backHref={`/${role}/orders`}
        backLabel="← Все заказы"
        cartHref="/clinic/cart"
        key={`${organizationId}:${id}`}
        orderId={id}
        organizationId={organizationId}
        api={api}
        onDownload={async (documentId) => {
          const result = await api.downloadDocument(documentId);
          const url = URL.createObjectURL(result.blob);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = result.fileName ?? "document.pdf";
          anchor.click();
          URL.revokeObjectURL(url);
        }}
        renderConfirmation={(data, refresh) => (<>
          <OrderResponseDeadline order={data.order} locale={locale} role={role} />
          {role === "supplier" ? <OrderConfirmationPanel
                      available={data.order.status === "AWAITING_CONFIRMATION"}
                      order={{
                        ...data.order,
                        items: data.order.items.map((item) => ({
                          ...item,
                          offer: item.offer ?? {
                            productVariant: {
                              product: { canonicalName: "Товар" },
                            },
                          },
                        })),
                      }}
                      onConfirm={async (decisions) => {
                        try {
                          await api.confirmSupplierOrder(data.order.id, {
                            decisions,
                          });
                          await refresh();
                          return null;
                        } catch (cause) {
                          return cause instanceof Error
                            ? cause.message
                            : "Не удалось подтвердить заказ";
                        }
                      }}
                    /> : null}</>)}
        renderFulfillment={
          role === "supplier"
            ? (data, refresh) => (
                <>
                  <PermissionFields required={["shipment.manage"]}><ShipmentPanel
                    order={
                      {
                        ...data.order,
                        buyer: data.order.buyer ?? { displayName: "Клиника" },
                        items: data.order.items.map((item) => ({
                          ...item,
                          offer: item.offer ?? {
                            productVariant: {
                              product: { canonicalName: "Товар" },
                            },
                          },
                        })),
                      } as ShipmentOrder
                    }
                    api={api}
                    onChanged={refresh}
                    returns={data.returns}
                    pickupDefectWait={data.pickupDefectWait}
                  />
                  </PermissionFields>
                </>
              )
            : undefined
        }
      />
      {role === "clinic" && frontendFeatures.trust ? <PermissionBoundary required={["trust.review.create"]}><OrderReview key={`${organizationId}:${id}`} api={api} orderId={id} /></PermissionBoundary> : null}
      {process.env.NEXT_PUBLIC_CDEK_SANDBOX === "true" ? <PermissionFields required={["delivery.view"]}><CdekSandboxPanel key={`cdek:${organizationId}:${session.sessionId}:${id}`} api={api} orderId={id} locale={locale} supplier={role === "supplier"} storageKey={session.sessionId ? cdekDraftKey(organizationId, session.sessionId, id) : undefined} /></PermissionFields> : null}
    </div>
  );
}
