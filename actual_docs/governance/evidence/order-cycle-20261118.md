# Order pipeline verification — 2026-11-18

Status: INCOMPLETE overall certification; desktop and mobile390 RU happy path and partial goods return/refund PASS. Mobile branch/localization matrix remains in progress.
Chrome file-access blocker resolved after user permission change; original upload succeeded.
This is verification evidence, not a second backlog or production acceptance.

## Target and scope

Canonical PlatformaMarket main46d65a7b plus existing dirty source. Local API4012,
web3000, dedicated PostgreSQL5434/market_cdek_local_20261118. Ordinary JWT and
ROLE_BASED; only synthetic actors/transactions. Payments mock; CDEK disabled.
Cloud and existing local databases unchanged. No product source edits or deployment.

## Observed browser path

Clinic login -> catalog -> product -> Almaty city selection -> 2 units in cart ->
checkout -> supplier order -> full unchanged confirmation -> invoice stage.
Order `c2c28174-ad64-47ce-8741-a5c0f30b37af` / `SO-CE86AE58F3FB-01`,
Tokuyama Shield Force Plus, 2 x 839604 minor KZT = 1679208 minor KZT.
Initial checkpoint: CONFIRMED / UNPAID, version2.
Continuation: uploaded invoice -> buyer payment claim -> supplier confirmation ->
shipment DRAFT/PLANNED/PACKING/READY/DISPATCHED/IN_TRANSIT -> cumulative receipt1
(PARTIALLY_DELIVERED) -> receipt2 (DELIVERED). Then GOODS return1unit -> AGREED ->
GOODS_SENT -> GOODS_RECEIVED -> refund proof -> REFUND_SENT -> buyer confirms
REFUND_RECEIVED. Final order DELIVERED / PAID, version18; refund839604minor KZT.
All transitions used normal browser controls, synthetic documents and no real money.
The shipment used a synthetic carrier/tracking number; this is not CDEK acceptance.
Supplier confirmation proceeds directly to invoice, no second buyer approval.
Both buyer and supplier see the same order and amount.

## Confirmed gaps / classification

1. Product, CART-04/P1: checkout creates ACTIVE inventory reservation for30min
   before payment. Buyer and supplier UI display it; API reservationState confirms.
   Accepted requirement is7 calendar days invoice validity without prepayment reserve.
2. Product, PAY-02: REPORT_TRANSFER without documentId returns400 with required
   documentId validation. Accepted requirement permits payment claim without receipt.
3. Product flow, SHIP-01/02: current cart does not select/fix delivery; unchanged
   supplier confirmation goes to invoice without delivery conditions. The separate
   proposal API can persist agreed PICKUP, but that is not the tested browser path.
4. Product consistency: product search shows stock, but comparison in Pavlodar
   removes all balances because warehouse city differs, while still showing carrier
   delivery. Stock is fresh25 at supplier Almaty warehouse. Selecting Almaty through
   UI permits purchase. Cross-city carrier purchase remains unverified/blocked by
   this city/stock coupling; do not claim a provider coverage failure.
5. Fixture prerequisite: completed organization questionnaire is not completed
   invoicing requisites. Auto-generation correctly reports missing legal form,
   bank account, tax status, confirmed requisites and order line VAT snapshot.
6. Environment RESOLVED: initial Chrome file chooser denial retained in history.
   After user enabled file access, original upload and subsequent proof uploads passed.
   No alternative channel was used to bypass the denial.
7. Fixture permissions: buyer review eligibility returns role denial. This is not
   evidence of a review feature defect; initial actor role lacks review permission.

8. UI limitation: tested shipment creation auto-selected remaining order quantity;
   no explicit method or per-item quantity selection was exposed in that form.
   Separate API tests created two PICKUP shipments of1unit each successfully.

## Current automated evidence

- API domain suites:61 files passed,4 skipped;411 tests passed,4 PostgreSQL tests
  skipped. Commands scoped to commerce/inventory/payments/logistics/documents/fees.
  Earlier focused56 are included in this411, not additive.
- Runtime probes:27 PASS /1 FAIL in api-results.json,
  concurrency-proposal-results.json and guards-results.json. FAIL is optional proof.
- PASS: negative quantity validation; supplier cannot create buyer cart; buyer
  cannot confirm seller order; anonymous read403; foreign seller read denied;
  unpaid shipment denied; buyer shipment creation denied; stale version conflict.
- PASS: two suppliers -> two orders; identical checkout replay -> same checkout;
  cancel one leaves other awaiting confirmation; repeat cancel -> same event;
  idempotency key with different payload ->409.
- PASS: concurrent checkout20+20 against23 available permits one; losing checkout
  conflicts; cancelling winner restores exactly23, no residual reserve from loser.
- PASS: proposal publish/replay/replacement; old proposal acceptance409; current
  whole proposal acceptance; quantity2->1, total839604, pickup delivery0/NONE;
  two immutable history entries,24h lifetime; change request does not mutate items
  or money; own request withdraw succeeds. Proposal order:
  `fa4ae020-77d5-489c-b354-455c99665dfd` (API evidence, not browser acceptance).

Harness diagnostics retained: first concurrency attempt used nonexistent cart GET
and obtained undefined ID; corrected to documented buyer cart list, then actual
concurrency passed. Initial anonymous expectation401 corrected after inspecting
403 error envelope with no order data; subsequent fresh read confirms denial.
These are harness corrections, not fixed product defects or hidden test failures.

## Continuation evidence

Additional money/split runtime matrix:8 PASS (money-split-results.json).
Payment claim stays UNPAID; half payment leaves839604minor outstanding; confirming
the same claim with the same key returns the same event; unagreed partial shipment
and simple cancellation after received money return409. Top-up produces PAID,
confirmed1679308, remaining0, overpaid100minor. Two independent1unit PICKUP
shipments succeed; third exceeds ordered quantity and returns409.
Order6113f861-d7ab-4cfe-b302-a16fb2e2f390 remains PAID with two DRAFT shipments.
Initial overpayment assertion used wrong field overpaymentAmountMinor; corrected
to contract overpaidAmountMinor, fresh read confirms PASS. Original diagnostic saved;
no product fix or repeat checkout was needed. Combined probes35 PASS/1 FAIL.

Main-order internal commission events: RECEIVED83960 + RECEIVED83961,
RETURNED-83961minor; net83960minor. CREATED projection is not added as accrual.
Refund does not automatically restock goods: explicit return-condition handling
remains separate. These are internal accounting events, not bank settlement.
Evidence: ui-cycle-final.json, partial-receipt.json, money-split-final.json.

## Remaining scenario matrix

| Scope | Status / dependency |
|---|---|
| Catalog/cart/checkout/unchanged confirmation | Browser path PASS, requirements gaps above remain FAIL |
| Generated invoice | PASS API new synthetic requisites/tax fixture; PDF visual PASS, final history visible in browser |
| Uploaded invoice -> payment claim -> confirmation | PASS browser, synthetic manual-payment path |
| Partial/extra payment and agreed paid composition | PASS runtime API, bilateral reduction2->1 then shipment; browser path NOT_RUN |
| Shipment split / handoff / receipt | Split PASS API; handoff and partial/full receipt PASS browser; shortage/resupply PASS API, browser path NOT_RUN |
| Returns/refunds | Partial GOODS PASS browser; full paid cancellation/refund PASS API plus final UI read; full GOODS return PASS API |
| Signing/authority/immutable final documents | NOT_RUN, real/legal confirmation separate |
| Commission and final reconciliation | Internal receipt/return event amounts verified; external settlement NOT_RUN |
| Proposal reminder12h/expiry24h | PASS service+PostgreSQL with injected time, quiet hours and replay; wall-clock scheduler NOT_RUN |
| CDEK sandbox commercial integration | NOT_RUN this local cycle; prior cloud create/reconcile/cancel remains separate evidence |
| Webhook/crash recovery, unknown real payments | NOT_RUN current runtime; unit/mocked coverage is not provider acceptance |
| Mobile RU/KK full cycle | NOT_RUN; desktop RU path verified |
| Legal/provider contractual readiness | Pending external confirmation; no conclusions inferred |

## Reproduction and continuation

Ignored evidence/scripts/logs and screenshot: `.tmp/order-cycle-20261118/`.
Historical invoice-blocked.png retained. completed-return.png captured and visually
inspected: order completed, amount16792.08KZT, test actors. Invoice/payment/refund
PDFs explicitly mark synthetic/no real financial or legal effect; refund PDF rendered
via Poppler and visually inspected. Original UI order retained; no direct DB state
changes forced progress. Browser date fill initially remained empty; normal setValue
and blur corrected input before submission (harness interaction, not product fix).

Remaining work: synthetic invoicing requisites/VAT, generated invoice/signing,
full GOODS return, browser execution of newly tested API branches, actual timers,
recovery and mobile/localized flow. CDEK remains disabled in this stand; cloud sandbox
results are separate. No claim of complete E2E certification or production readiness.
No product edits/commit/push/CI; failed acceptance and unrelated WIP remain.

### Continuation 2 plan
Prior main UI/partial refund PASS -> full paid cancellation evidence missing ->
reuse paid split order6113f861 for cancellation/refund, without changing product code.
Risk: money/stock and lifecycle. Check early/refused actions, exact refund including
100minor overpayment, cancellation of both draft shipments, one stock restoration,
replay and final REFUNDED. Then inspect available discrepancy/docs contracts.
Only disposable PG5434, API4012; preserve old results and synthetic fixtures.

### Continuation 2 results

32 additional runtime assertions PASS: cancellation10, paid-part9 (including5
repeated half-payment prerequisites), resupply7, resupply-document6. These are
execution counts, not32 unique business requirements. Earlier35PASS/1FAIL remain;
aggregate67PASS/1FAIL runtime assertions. Optional receipt FAIL remains unchanged.
No product-source implementation or test-suite rerun is claimed.

- Full cancellation reused6113f861-d7ab-4cfe-b302-a16fb2e2f390. Refund1679308minor
  includes100minor overpayment. Supplier acceptance cancelled both draft shipments
  and restored exactly2 on-hand/available units without changing reserved quantity.
  Replay did not restore stock twice. Buyer cannot self-approve or confirm money
  before supplier proof. Final CANCELLED/REFUNDED; second refund denied409.
  Browser read confirms cancelled order, returned payment16793.08KZT and remaining
  overpayment0. full-refund-ui.png inspected; role-denied review toast is still present.
- paid-part-results.json: new order from paid-part-order.json, original2units,
  half confirmed839604minor. Proposal alone leaves original amount; supplier cannot
  accept own proposal403; buyer acceptance reduces payable amount to839604, marks
  PAID and invalidates old invoice reference. One-unit shipment is then permitted.
- resupply-results.json: same paid-part order shipment dispatched normally. SHORTAGE
  claim actual0/sent1 created, draft hidden from supplier, submitted and agreed.
  Dispatch creates one linked replacement, command replay returns same event.
  Replacement receipt1 completes order DELIVERED; original missing unit is not
  falsely recorded as received. No CDEK or actual goods movement.
- resupply-doc-results.json: TRANSFER and SETTLEMENT working drafts prepared;
  replay returns same document, buyer downloads PDF and SHA256 matches.
  Both pages rendered and visually inspected. VISUAL FAIL: final warning
  'РАБОЧИЙ ЧЕРНОВИК — НЕ ПОДПИСАНО' splits across pages, leaving 'ПОДПИСАНО.'
  alone on page2. First-page disclaimers remain, but this pagination is misleading.
  Files resupply-transfer.pdf/resupply-settlement.pdf and page PNGs retained.
  No signature, authority or approved legal form acceptance is claimed.
- document-readiness.json: invoice still blocked by missing legal form, supplier
  bank/tax details, unconfirmed requisites and frozen order VAT snapshot. Completed
  paid order also correctly blocks invoice replacement. New synthetic legal/tax
  fixture/order is needed; do not edit historical snapshots to force generation.

Harness diagnostics: paid-part builder initially had nested-template quoting error,
then index()/indexOf typo; both failed before any API execution. Corrected builder
ran once successfully. Prior browser tab claim timed out; separate fresh Chrome tab
loaded existing final order without mutation. No permission/auth bypass.

Remaining: generated invoice with proper new fixture, real/legal signing inputs,
full GOODS return, timers15/30/60min and proposal12/24h, recovery/webhooks, mobile/KK
and UI execution of paid-part/discrepancy branches. CDEK remains disabled locally.
No commit/push/CI: verification incomplete and known acceptance failures retained.

### Continuation 3 plan
Prior invoice blocked by fixture -> prepare synthetic requisites and tax on one test
offer through normal APIs -> create new order and verify preview/issue/replay/checksum.
Full GOODS return on completed test fixture; no historical VAT snapshot mutation,
no product edits, legal signature or provider calls. Risk checks: role/version/amount,
immutable invoice, duplicate refunds. Existing PDF pagination FAIL preserved.

### Continuation 3 results

27 canonical assertions PASS: fixture3, generated-invoice8, full-goods-return9,
proposal-timer-window7. Aggregate94PASS/1FAIL runtime/service assertions, excluding
superseded timer harness assertions. Earlier PDF pagination visual FAIL remains.
No product code change. Ordinary authorized APIs mutate only local test fixtures.

Synthetic prerequisites: clinic/supplier requisites saved and confirmed through API;
supplier NOT_VAT_PAYER effective2026-01-01, explicitly fictional bank TESTKZ00 and
checksum-valid zero-BBAN IBAN. This is no real banking/tax verification. VAT applied
only to offerbc51d439-8424-4919-83ee-46e84114756a via preview hash/apply. Old order
snapshots untouched. Requisites readiness now PASS; old snapshot issues remain valid.

New order64efd642-d1d8-44f4-9b2b-28b218980389 / SO-2438FBFE0003-01:
- Generated invoice PM-INV-2026-00000001, one unit839604minor, VAT0. Buyer cannot
  prepare supplier invoice403; wrong preview checksum409; prepare/issue replay
  preserves document/event. Buyer download SHA256 matches confirmed invoice.
- generated-invoice.pdf one page rendered and visually inspected: amounts, tax,
  bank marked SYNTHETIC TEST BANK - NO PAYMENTS, explicit system confirmation not
  digital signature. No clipping/pagination defect in this invoice.
- Normal API claim/confirmation/shipment/receipt then full GOODS return. Cancellation
  after dispatch denied; receive returned goods before send denied; refund proof
  before goods receipt denied. Goods receipt does not make inventory sellable.
  Full839604 refund received, second full return409; receipt commission83960 and
  return-83960 exactly net0. Order remains DELIVERED/PAID, returnREFUND_RECEIVED;
  this differs from pre-shipment cancellationREFUNDED and is recorded, not silently
  normalized. Browser shows completed/paid plus full refund amount separately.
- Browser invoice history confirmed, screenshot generated-invoice-ui.png inspected.
  Existing role-denied review toast still appears; no browser execution claim for
  API-created transitions.

Proposal timers: new isolated orders created through API; compiled runtime
OrderProposalTimersService.processOrder(orderId, explicitNow) invoked against
PG5434 for only those IDs. No global clock changes or timestamp DB edits.
Before12h no reminder, quiet hours09:00–20:00 respected, eligible reminder once,
before24h pending, exactly24h EXPIRED/REVIEW_REQUIRED without cancellation;
replay one expiry notification and subsequent acceptance409. This proves service
transaction effects, not cron/queue delivery over24 real hours.
Initial proposal-timer-results.json expected notification at12h even when local
hour8; failed expectation contradicted roadmap AGR-09/AGR-17. Preserved initial
result; corrected fresh fixture results in proposal-timer-window-results.json.
Future-time fixtures are retained as isolated test evidence, not live deadlines.

Remaining: payment-review15/30/60 work-minute schedule with primary/backup fixture,
actual scheduler/queue/recovery/webhooks, signing/legal authority, mobile/KK,
UI execution of paid-part/discrepancy and generated-invoice creation actions.
CDEK disabled; provider evidence separate. No product edits/commit/push/CI.

### Continuation 4 plan
Payment-review policy lacks second eligible test member. Add synthetic local-only
backup fixture with only payment.transfer.confirm, configure policy via API, create
pending claim normally. Verify15/30/60 minute boundaries, deduplication after new
service instance, unchanged money and held stock. Check queue/outbox isolated tests;
mobile UI if browser available. No real messages, signatures or provider calls.

### Continuation 4 results

Payment policy fixture: initial API had one eligible member and no policy. Added
local-payment-backup-1811@example.invalid only to isolated PG5434, with a dedicated
role containing payment.transfer.confirm only; random password not exported. No
other member/role changed. Saved policy normally through API: two different actors,
Asia/Almaty, synthetic24/7 working windows. Separate off-hours calculation tested.
This is test setup, not verification of invitations or production access management.

payment-review-results.json one pending-claim assertion PASS;
payment-review-timer-results.json9 PASS. Aggregate104PASS/1FAIL runtime/service
assertions; optional receipt FAIL and PDF visual FAIL remain unchanged.
- New ordinary checkout/invoice/payment claim; only one eligible policy-bearing
  pending claim verified before invoking PaymentReviewService.tick(explicitNow).
- Before15 no reminder; at15 exactly one to primary; before30 no backup, at30 one
  to backup; before60 no support ticket, at60 exactly one internal support case.
- Failure injected after notification upsert inside actual PostgreSQL transaction:
  notification and marker rolled back; retry succeeded. New service instance did
  not duplicate reminder or support case. This simulates handler restart, not OS kill.
- Escalation left UNPAID and HELD_TRANSFER. No money confirmed or inventory released.
- Working-minute calculation excludes off-hours (Monday17:50 to Tuesday09:20,
  Monday-only09–18 schedule yields10).24/7 runtime fixture isolates threshold tests.
- Support case is local synthetic data, no partner/support communication sent.
  Claim intentionally remains pending/escalated; fixtures retained for inspection.

Focused queue/outbox tests: npm exec --workspace=@marketplace/api -- vitest run
--dir src src/platform/jobs/background-queue.service.spec.ts
src/platform/outbox/outbox-dispatcher.service.spec.ts:2files/10tests PASS.
Evidence queue-outbox-tests.log. Coverage includes handler registration before first
persisted job, API producer-only, disabled queue, production connection failure,
all handlers before publish, exponential retry, dead-letter, stale lease recovery,
and concurrent-dispatcher claim loss. Redis/BullMQ are mocked in this suite.
Runtime log confirms Redis queue disabled, DB-backed inline fallback. No actual
Redis outage/restart/queue worker recovery acceptance is claimed or configuration changed.

Mobile RU browser smoke390x844: final order loads, page scrollWidth375 <= innerWidth390;
order/document/return text visible, document->return click and Left/Enter keyboard
switch back to documents PASS; mobile menu opens and settings navigation works.
Tab list scrolls horizontally within its own region; page does not overflow.
Screenshots mobile-order-ru.png, mobile-return-ru.png visually inspected. This is
read/navigation smoke, not full checkout/payment/refund action cycle at phone size.
Signing settings shows identity/EDS prerequisite and no authorized signer for test
actor; screenshot mobile-signing-gate.png inspected. No fabricated identity or EDS.
Temporary viewport reset. KK not tested; no language toggle exposed in inspected
order/profile menu/organization settings. This alone does not prove localization absent.

Remaining: actual cron/Redis/worker recovery, provider webhooks/end-to-end delivery,
full mobile RU/KK and UI execution of API-only branches; signing requires approved
test identity/authority/certificate setup. Existing business/PDF defects need separate
fix and regression verification. No product edits/commit/push/CI/deployment.

### Continuation 5 plan
Docker server available, redis:7-alpine already installed. Separate labeled container
on loopback6387, no shared volumes/source copies; existing API4012/web3000 unchanged.
Use compiled BackgroundQueueService and synthetic handler in child process. Verify
producer-only persistence, Redis restart, worker crash/reclaim and application-side
idempotency. Preserve logs, stop only owned process/container after verification.

### Continuation 5 results

Actual Redis/worker recovery5 assertions PASS (redis-recovery-results.json).
Aggregate109PASS/1FAIL runtime/service assertions. Browser KK acceptance FAIL
below is separate; previous optional-receipt/PDF failures remain unchanged.

Docker server29.9.2 available; reused local redis:7-alpine image, no download.
Owned container market-order-cycle-redis-1811, ID
3c605814571d1a2343fdfb8d7bb3c7699aa2ca57e39b16119869980eb934f880,
label task=order-cycle-20261118,127.0.0.1:6387, AOF appendfsync always.
Compiled Market BackgroundQueueService ran in separate node processes, not a mock:
- API producer accepted same jobId twice but persisted one waiting job.
- Actual docker restart retained waiting job in Redis.
- Worker recorded synthetic Redis effect, then was killed via owned child handle
  while job active. New worker reclaimed it after native BullMQ stalled lease.
- Final completed, stalledCounter1; atomic handler SET-NX effect guard kept count1.
This proves at-least-once recovery and explicit synthetic handler idempotency;
it does not prove exactly-once payment/shipment side effects or whole app restart.
Logs redis-worker-crash.log/redis-worker-recover.log. Child processes terminated;
container stopped after verifying exact ID/task label, retained for evidence.
Original API4012/web3000 and test DB unchanged. Redis remains disabled there.

KK mobile390x844 examined via supported workspace query lang=kk from source
workspace-locale.ts. Screenshot mobile-order-kk.png captured and visually inspected.
No page overflow (scrollWidth375,innerWidth390). Two confirmed localization gaps:
1. Shell and response deadline translate, but order title/status, stages, items,
   payment/docs/return labels remain Russian; a mixed-language critical order page.
2. Clicking visible 'Все заказы' navigates to /clinic/orders without lang=kk and
   returns Russian shell/loading. Link href and actual navigation both verified.
Date displayed as2026 M11; recorded visual output, no date-format policy inferred.
Temporary viewport reset. No source localization fix or full KK mobile acceptance.

Remaining: full order-domain crash/reconciliation/webhook tests, full mobile/action
cycles in RU/KK, actual scheduled domain jobs, signing with approved test identity,
and fixes/regressions for documented business/PDF/localization failures. External
CDEK/payment providers remain outside this local run. No source edits/commit/push/CI.

### Business-operation fault verification plan
Owner selected item1 only: order money/stock faults and replay. Fresh synthetic
order, normal API preparation, real workflow/access services on disposable PG5434.
Inject exception after outbox insert (end of domain transaction); compare complete
order/claims/reservations/balance/events/metrics snapshots. Then concurrent commands,
committed-but-response-lost replay, receipt and goods-refund duplicates. Provider
unknown-result/webhook checks use isolated existing suites, not live services.
No product edit; preserve prior evidence and all unrelated WIP.

### Business-operation faults (owner-selected item1)

Follow-up: owner authorized the fix. Recovery and out-of-order regressions now
pass locally; the original stranded event was recovered. See
[payment webhook recovery](payment-webhook-recovery-20261118.md). The findings
below describe the pre-fix verification and remain preserved.

Scope: verification only; main46d65a7b plus39 pre-existing dirty tracked files.
Local API4012/PG5434, ordinary authenticated API fixture preparation. No source edits.
31 focused fault assertions PASS /1 FAIL, plus2 fixture preparation assertions PASS.
Files business-fault-results.json18PASS, business-kill-results.json3PASS,
provider-unknown-pg-results.json7PASS, webhook-fault-results.json3PASS/1FAIL.

Workflow money/stock (real PostgreSQL and compiled OrderWorkflowService, real
AccessControlService with ROLE_BASED): CONFIRM_TRANSFER, RECEIVE_SHIPMENT,
RECEIVE_RETURN_GOODS, SEND_MANUAL_REFUND, RECEIVE_MANUAL_REFUND each tested with
an exception after actual outbox insert at transaction end. Full order/claim/
return/reservation/balance/shipment/event/outbox-count/commission snapshots remain
identical after rollback. Two concurrent HTTP commands with different keys but
same expected version yield201/409; repeating committed winning command returns
same event with no snapshot delta. These races use two requests of one authorized
actor, not two separately provisioned employee identities. Lost-response case is
application retry after disregarding first result, not a severed TCP connection.
Payment1679208minor consumed exactly2 stock/reserved units once; receipt above sent
quantity rejected409; final full goods refund1679208 and commission net0.

Actual process crash: separate owned child ran payment confirmation on fresh order,
paused after outbox insert before commit, then SIGKILL. Parent verified exact child
PID/order marker before kill. PostgreSQL rolled back all uncommitted changes.
Original command retried through running API: one payment result, one workflow event,
one outbox event and2 units consumed; replay same event. Main API not killed.
Artifacts business-kill-command/final/results and child log retained; child exited.

Provider unknown result: compiled CdekSandboxShipmentService + actual PostgreSQL,
fully in-memory synthetic adapter (zero network). Lost creation reply -> UNKNOWN;
repeat create does not call adapter again; stable number read -> SUBMITTED.
Lost cancel -> CANCEL_UNKNOWN; no blind second cancellation; provider read proof
-> CANCELLED. Commercial order/money unchanged. Synthetic fixture retained on
business-kill order. This is not a real CDEK request or changed runtime enable flag.

External-payment isolated suites:4files32tests PASS (settlement, webhook signatures,
CDEK adapter, integration-webhook ingress); payment-recovery suite15tests PASS.
Includes durable provider-success reuse after local failure, capture ledger recovery,
cancellation recovery and concurrent finalizer behavior. Logs provider-fault-tests.log,
payment-recovery-tests.log. These suites mock dependencies; not provider acceptance.

CONFIRMED P1 DEFECT: payment webhook can remain PROCESSING permanently after crash
between successful inbox claim and guarded processing. Signed synthetic event on
provider SYNTHETIC_FAULT, no transactionId and no external adapter. Exception after
actual updateMany claim reproduced crash window. New PaymentWebhooksService.process
cannot reclaim it; fresh DB read still PROCESSING/attempt1. retryInbox predicate
RECEIVED/FAILED excludes it (retryEligible0). There is no claim lease recovery here.
Event d910f223-d68c-465f-981f-5ef1288aab6b retained, results + webhook-stuck-recheck.json.
Effect: a legitimate provider notification may be stored but never applied after
worker failure. No money-loss amount or real affected customer is inferred.
Signed duplicate normal event reuses ID; same ID with changed payload409; invalid
signature401 before persistence. No assertion of complete out-of-order payment
settlement coverage; that remains required after resolving the recovery blocker.
Initial harness assumed seeded MOCK provider, absent here: attempt stopped before
mutation. Added dedicated SYNTHETIC_FAULT fixture, per-process random HMAC secret
never logged/saved, then actual cases ran. No production provider configured.

Next minimal fix scope: recover stale PROCESSING inbox claims with lease/token and
safe conditional finalization; test retry/concurrency/idempotency and transaction
side effects before declaring the failure path ready. Fix not implemented in this
verification task. Item1 acceptance remains FAIL, not complete readiness.
No commit/push/CI; docs diff-check PASS; unrelated work preserved.

### Mobile continuation after green CI (2026-11-18)

CI44368302482 all4 jobs and Security44368302428 both jobs SUCCESS on bc95da93.
Chrome recovered through extension3; actual stand and screenshots available again.
Same canonical local stand3000/API4012/PG5434, synthetic accounts, no CDEK calls.

390x844 RU browser main cycle PASS: clinic catalog/search/product ->2units -> cart
with amount1679208minor -> checkout -> supplier confirmation2 -> generated invoice
PM-INV-2026-00000002/R1 preview and issue -> buyer proof -> supplier confirms full
payment -> shipment DRAFT/PLANNED/PACKING/READY/DISPATCHED/IN_TRANSIT -> cumulative
receipt1 then2 -> DELIVERED -> GOODS return1unit839604minor -> supplier agreement ->
buyer GOODS_SENT -> supplier GOODS_RECEIVED -> synthetic refund PDF -> REFUND_SENT
-> buyer REFUND_RECEIVED. Order3d21b9f4-4b97-4501-bba6-b70ad2f65836,
SO-2E3A319B4B35-01; shipment11518b39-5042-4036-8a36-9f3948e1264c,
LOCAL-MOBILE-1811-01. All transitions via browser controls, API only final readback.
Readback saved .tmp/order-cycle-20261118/mobile-main-final.json.

Observed checks: empty payment date rejects and retains comment/file; native AX
setValue persists datetime whereas Playwright fill was lost on React rerender
(tool input issue, no product rewrite). Successful submission creates one visible
claim; reload persists payment/receipt/return states. Empty tracking does not advance
shipment but exposes no visible error in two observations: UX gap, not PASS feedback.
Confirmation dialog visually inspected at390; page scrollWidth375 <= viewport390.
Supplier normal login initially happened at default desktop viewport because a new
tab does not inherit the override; applied390 before all supplier order actions.
Full mobile login remains NOT_RUN. Clinic session restored in initial mobile tab.

Screenshots: mobile-full-confirm.png is JPEG bytes from standard screenshot API;
mobile-full-return-complete.png is PNG captured via documented tab CDP after standard
capture returned an unreadably scaled image for the other tab. PNG visually inspected;
no browser protection bypass and no page content mutations. Main return confirmation
and controls fit390. Remaining matrix: alternate order branches,360stress,KK full
cycle/navigation,keyboard/dialog recovery and normal mobile sign-in.

### Mobile alternative branches and blockers (2026-11-19)

Previous result: main mobile390 RU order/partial goods refund PASS -> new browser
checks below -> evidence only; no replacement of prior product implementation.

- Repeat purchase from completed order PASS: current stock14->12 diff displayed,
  checkout blocked until explicit acceptance, organization confirmation retained.
- Unpaid cancellation PASS: order48575f6a-8d89-415c-8eb9-1fe557493a65,
  SO-D841402E1731-01; History tab contains cancellation form. Reason + no-transfer
  assertion -> CANCELLED, payment not required, remaining0, history event present.
  Initial search in Returns was a discoverability issue, not missing permission.
- Repeat purchase from cancellation before confirmation FAIL: button offered but
  operation does not create cart; only reload button visible without explanation.
  Source order-reorder.ts excludes acceptedQuantity0 lines; do not claim all
  cancellation repeats supported. No product fix in this verification scope.
- Partial confirmation BLOCKED: new orderfd2bff24-37e3-4da8-86ca-5b1521f9f8d9,
  SO-4575412BEBD5-01,2units. Dialog1unit previews839604minor. Missing reason is
  rejected; entered quantity/reason survive Escape close/reopen, focus returns
  to trigger. Submission with filled OTHER reason failed; changed reason category
  to insufficient stock and captured network: POST confirm409, workflow read200.
  Toast: 'Опубликуйте полное предложение изменений с окончательной стоимостью
  доставки'. commerce.service.ts:960 explicitly rejects PARTIALLY_CONFIRMED.
  Readback statusAWAITING_CONFIRMATION/version1/proposalStateNONE. Existing dirty
  proposal-domain work and old confirmation UI disagree; no bypass or overwrite.
  Blocked order remains unpaid/unconfirmed for focused continuation.
- RU mobile normal clinic logout/login PASS, account cabinet restored and handoff
  hash removed. Supplier earlier login was desktop: supplier mobile login NOT_RUN.
- KK detailed order/return labels remain RU; repeat purchase link loses lang=kk
  and opens RU cart. Full KK cycle FAIL localization acceptance, not complete.
- 360px buyer menu opens/closes on Escape; document width345 <= viewport360.
  Browser viewport capability applied to selected tab, not necessarily bound tab;
  verified actual DOM width and used documented tab CDP for360 geometry. Supplier
  dialog screenshot360x800 visually inspected: quantity/reason/summary/actions fit,
  content internally scrollable. mobile-partial-blocked.jpg saved locally.
  Buyer capture at360 timed out once; no visual PASS for that missing screenshot.
  Normal-login page/cabinet measured390; do not label entire new cycle360.
- Existing main completion persisted after fresh login: DELIVERED, paid1679208,
  refund received839604. No external payment or CDEK calls. Temporary viewport
  overrides cleared; completed order tab retained as deliverable.

Remaining mobile acceptance: resolve confirmation/proposal UI contract, meaningful
error feedback (repeat and empty tracking), KK localization/navigation, then full
mobile split/reduction/shortage/resupply and supplier sign-in. Those branch cycles
are NOT_RUN end-to-end here; older API evidence is not mobile evidence. Main390 RU
cycle and explicit checks above are PASS only within their stated boundaries.
CI repair remains published on main/bc95da93 with all CI and Security jobs SUCCESS.
Mobile notes are local additions to existing ongoing evidence; no new product commit.
