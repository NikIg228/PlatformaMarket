# CDEK sandbox: cloud deployment and UI verification, 2026-11-18

Status: DEPLOYED; supplier sandbox lifecycle PASS; buyer UI BLOCKED; final KK mobile visual check incomplete.

The owner authorized updating the existing Yandex Cloud Market stand and testing
the sandbox through its interface. No partner contact or production CDEK traffic.
The current stand password was obtained privately and supplier login, including
MFA, completed. Browser screenshots are available again.

## Scope and preserved behavior

Source: main `46d65a7bfc68c2ef23b038c1ec86e7e2515f8a74` plus explicit CDEK
overlays. The immutable build archive excludes unrelated order-proposal work.
Manifest, candidate diff and full logs: `.tmp/cdek-cloud-20261118/`.

The previous cloud release has no CDEK module. The candidate adds the already
tested sandbox lifecycle and UUID recovery, plus an explicit limited-stand
transport. Only an isolated proxy can reach the fixed educational CDEK host;
the API keeps its internal network. JWT, MFA, tenant checks, disabled payments
and ordinary outbound denial remain enabled. Normal production does not enable
the sandbox implicitly.

Review found an additional cancellation defect: a response containing another
shipment identity could overwrite the confirmed UUID and claim cancellation.
A PostgreSQL regression reproduced the failure before the fix and passed after
the guard. Conflicting identity now produces `CANCEL_UNKNOWN`, retaining the
confirmed identity for subsequent reconciliation.

## Candidate evidence

- API security: 43 tests PASS; controller: 4 earlier unchanged tests PASS.
- Proxy authentication, route and body bounds: 2 tests PASS; final lint PASS.
- Focused PostgreSQL cancellation regression: PASS after reproduced FAIL.
- Production configuration and base/sandbox Compose isolation: PASS.
- API v2 and web v1 images built, uploaded, and exact image IDs checked.
- Final API image: ordinary production denied, explicit limited-stand opt-in
  enabled, general outbound denied, cancellation identity guard present.
- All workspace types: 13 tasks PASS.
- All workspace tests: 2,379 PASS, 10 PostgreSQL tests SKIPPED without a database.
  These skips are not database acceptance; focused CDEK PostgreSQL evidence is
  recorded separately in this report and the UUID report.
- Release lint/UI contract and lint-policy tests: PASS. Production configuration,
  readiness contract (8 tests), rate-limit/error envelope (9 tests), production
  auth contract and final-image runtime split: PASS.
- The redundant offline web rebuild failed to fetch Google Fonts. Its prior
  successful image build was reused after manifest comparison proved unchanged
  frontend inputs. A subsequent RU/KK label-only correction received a fresh
  successful full image build including types, 19 focused UI tests and lint.
  Backend checks remain valid because the correction changes only two labels.

The first general verification attempt lost Docker during parallel typechecking.
The second, sequential attempt hit Node's automatic approximately 1,152 MB heap
limit. The third uses sequential tasks, one Vitest worker, a 2,800 MB container
and explicit 2,048 MB Node heap. It passed types and tests without reducing scope.
Logs preserve all three attempts.

## Cloud preparation

Rollback backup includes a database dump, original images/configuration, CRM
service identities and Caddy hash. Restore and the sole new CDEK migration were
rehearsed successfully on a separate disposable database, then that database was
removed. The sole additive CDEK migration was then applied to the stand during activation.

The candidate was activated with pinned images and hashed configuration. A
subsequent web-only label correction was deployed; API identity did not change.
API/web/worker/proxy are running, API readiness is healthy, no host ports were
published, and only the fixed-host proxy has an external network. CRM service
identities and Caddy configuration remain unchanged. Rollback artifacts remain
available. No contact with CDEK support or real CDEK endpoint was made.

The synthetic fixture uses existing TEST buyer/supplier organizations, a zero-value
order without commercial lines/payment, and only the missing test-role grants
needed for the delivery scenario. Its creation and grants have an audit record.
No catalog reseed or legal acceptance was fabricated.

## Actual supplier UI cycle

- Search Almaty and Karaganda, two packages (1,000 g and 2,500 g; each 20×20×10 cm),
  tariff 136 at educational 251,000 minor units, pickup points ALM1 → KAR1: PASS.
- Missing pickup-point validation retained input and prevented creation: PASS.
- Create once: UNKNOWN, registration UUID `7cffa9fc-192b-4b27-bbd1-a1cba1ffa593`.
- UI refresh by stable Market number: SUBMITTED/CREATED, confirmed UUID
  `bcfc7947-b6e7-4cbb-924b-331450569da8`, tracking `1110171089`.
- Reload retained the confirmed shipment, both packages and draft inputs. No
  second create action was offered. Database audit has one create_requested.
- Keyboard focus, cancellation confirmation and backing out without cancellation:
  PASS. Supplier then confirmed cancellation: CANCEL_PENDING → UI refresh →
  CANCELLED. Final version 5; confirmed UUID/tracking retained. Reload preserves
  cancellation and offers neither create nor cancel again.
- Commercial order remains AWAITING_CONFIRMATION / UNPAID / zero subtotal. This
  verifies delivery isolation, not commercial checkout, payment or fulfillment.

Stored providerStatus remains its last reported CREATED after confirmed deletion.
The UI now labels it explicitly as the last status received from CDEK in RU/KK;
this historical field is distinct from the confirmed cancellation state.

## UI acceptance and limits

Inspected desktop and 390×844 screenshots cover the supplier panel, loading,
validation, submitted/cancelled states and visible keyboard focus. Button height
44 px and font 14 px; document width 375 px at a 390 px viewport, no horizontal
overflow. Long shipment numbers wrap. Confirmation is inline, not a modal.
No new empty-provider-result or forced-network-failure UI scenario was injected;
focused tests cover those states. No adjacent redesign was performed.

RU final desktop/mobile screenshots are valid. KK mobile was visually inspected
before the label correction. Final KK text is present in DOM, but repeated
screenshots after navigation were incorrectly scaled by the browser tool,
including one fresh-tab attempt. These captures are NOT visual PASS for the final
KK label. Viewport override was reset; supplier result remains open in Chrome.

Buyer login with MFA succeeded, but all clinic pages are gated by an incomplete
organization questionnaire. The test employee lacks organization-management
permission. No access guard was disabled and no questionnaire/acceptance data
was invented. Buyer read-only delivery UI remains BLOCKED pending an authorized,
completed test-clinic profile.

An unrelated stand logout issue was reproduced once: the menu action reported
that the server did not confirm logout. Source uses credentials:omit for this
proof-based endpoint; incompatibility with the stand access cookie is a hypothesis,
not a captured HTTP diagnosis. Current supplier session was successfully revoked
through Profile → Active sessions, permitting normal buyer and supplier MFA
logins. Other sessions were not revoked. No auth implementation was changed.

## Evidence, publication and next step

Ignored artifacts in `.tmp/cdek-cloud-20261118/` include ui-created.json,
ui-submitted.json, ui-cancelled.json, fixture-receipt.json, activation.log,
web-copy-activation.log, final-cloud-health.log, build manifests/logs, and inspected
final-cancelled-ru-desktop.jpg / final-cancelled-ru-mobile.jpg. Prior screenshots
and failed/scaled captures remain distinguishable by filename.

Local source remains main at 46d65a7b plus scoped changes; unrelated WIP is intact.
No task commit/push or CI run is claimed while required buyer/KK UI acceptance
remains incomplete. Deployment is a separately authorized, completed stand action.
Next: provide an authorized completed test-clinic profile, verify its read-only
UI, and repeat the final KK mobile screenshot after browser capture recovery.
No repeat shipment creation is needed merely to recheck the label.

The [UUID report](cdek-uuid-20261118.md) and [sandbox API capability evidence](cdek-api-capabilities-20261118.md)
retain earlier results. Physical delivery, receipt, post-delivery returns and the
full commercial pipeline are not established by this test.
