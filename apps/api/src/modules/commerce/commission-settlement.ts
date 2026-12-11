import type { CommissionSettlement } from "@marketplace/schemas";
import { z } from "zod";

const snapshotSchema = z.array(z.object({
  orderNumber: z.string(), commissionMinor: z.string().regex(/^-?[0-9]+$/),
}));

export type CommissionSettlementEvent = {
  id: string;
  orderNumber: string;
  occurredAt: Date;
  kind: string;
  amountMinor: bigint;
};

type Input = {
  packageId: string;
  month: string;
  accruedMinor: bigint;
  snapshot: unknown;
  confirmedPayments: CommissionSettlement["confirmedPayments"];
  orderHistory: ReadonlyMap<string, CommissionSettlementEvent[]>;
  monthsWithPositiveReceipts: ReadonlySet<string>;
  appliedCredit?: bigint;
  usedReturnCredit?: bigint;
};

export function commissionSettlementMonth(at: Date) {
  // Same UTC+5 test policy as the monthly package, for periods starting in 2026.
  return new Date(+at + 5 * 3_600_000).toISOString().slice(0, 7);
}

export function commissionSnapshotOrders(snapshot: unknown) {
  const parsed = snapshotSchema.safeParse(snapshot);
  if (!parsed.success) return null;
  const totals = new Map<string, bigint>();
  for (const fact of parsed.data) {
    totals.set(fact.orderNumber, (totals.get(fact.orderNumber) ?? 0n) + BigInt(fact.commissionMinor));
  }
  return new Map([...totals].filter(([, amount]) => amount > 0n));
}

export function projectCommissionSettlement(input: Input): CommissionSettlement {
  const invoice = input.accruedMinor > 0n ? input.accruedMinor : 0n;
  const appliedCredit = input.appliedCredit ?? 0n;
  const usedReturnCredit = input.usedReturnCredit ?? 0n;
  const cash = input.confirmedPayments.reduce((sum, entry) => sum + BigInt(entry.amountMinor), 0n);
  const cashCapacity = invoice > appliedCredit ? invoice - appliedCredit : 0n;
  const appliedCash = cash < cashCapacity ? cash : cashCapacity;
  const snapshotOrders = commissionSnapshotOrders(input.snapshot);
  let requiresReview = !snapshotOrders;
  let reductions = 0n;
  const lateReturns: CommissionSettlement["lateReturns"] = [];

  for (const [orderNumber, accrued] of snapshotOrders ?? []) {
    const history = input.orderHistory.get(orderNumber) ?? [];
    let appliedForOrder = 0n;
    for (const event of history) {
      if (event.kind !== "RETURNED" || event.amountMinor >= 0n) continue;
      const returnMonth = commissionSettlementMonth(event.occurredAt);
      if (returnMonth <= input.month) continue;
      const amount = -event.amountMinor;
      const otherSourceMonth = history.some(receipt => receipt.kind === "RECEIVED" && receipt.amountMinor > 0n
        && receipt.occurredAt <= event.occurredAt && commissionSettlementMonth(receipt.occurredAt) !== input.month);
      // A mixed month can already net this return against other charges under P34.
      // Keep it on review until there is an approved source/allocation decision.
      if (otherSourceMonth || input.monthsWithPositiveReceipts.has(returnMonth) || appliedForOrder + amount > accrued) {
        requiresReview = true;
        continue;
      }
      appliedForOrder += amount;
      lateReturns.push({ id: event.id, orderNumber, occurredAt: event.occurredAt.toISOString(), amountMinor: amount.toString() });
    }
    reductions += appliedForOrder;
  }

  const revised = invoice - reductions;
  const coverage = appliedCredit + appliedCash;
  const earnedReturnCredit = coverage > revised ? coverage - revised : 0n;
  if (revised < appliedCredit || earnedReturnCredit < usedReturnCredit) requiresReview = true;
  return {
    packageId: input.packageId, confirmedPayments: input.confirmedPayments, lateReturns,
    accruedAfterReturnsMinor: requiresReview ? null : revised.toString(),
    debtMinor: requiresReview ? null : (revised > coverage ? revised - coverage : 0n).toString(),
    returnCreditMinor: requiresReview ? null : (earnedReturnCredit - usedReturnCredit).toString(),
    appliedCreditMinor: appliedCredit.toString(),
    usedReturnCreditMinor: usedReturnCredit.toString(),
    unallocatedPaymentMinor: (cash - appliedCash).toString(),
  };
}
