# CLINIC-PAYMENT-CONTEXT-20261121

## Локальная приёмка 22.11.2026

Scope: сверка незавершённых proposals/clinic payment с актуальным roadmap,
исправление подтверждённых дефектов, полный список оставшейся приёмки.
Основа main4476d910; CI и push запрещены текущим поручением. Готовое не переписывать;
пустые canonical cards, другие WIP и рабочая БД сохраняются.
Применены market-analyze-product, market-change-commerce-domain, market-review-access,
market-run-verification: различать требование/код/evidence, сохранять tenant/branch
изоляцию и точные деньги, применять только целевые проверки.

Предыдущий результат: unit/PG оплаты PASS21.11, визуальная приёмка отсутствует →
новая сверка выявила отсутствие branch scope в новом OrderPaymentService и
несовместимую nullable JSON E2E-фикстуру → минимальный delta: ограничить новые
payment-options/card-payment членством филиала и нормализовать JSON при копировании.
Риск payment fix: доступ к чужому филиалу, включая повтор начатого платежа.
Focused gates: unit deny/allow/replay, один существующий payment PostgreSQL test
на disposable dentmarket_audit_20260914; affected API/E2E types и diff hygiene.
Общий CI/release/E2E, перезапуск dev, рабочие миграции и реальные платежи не выполнять.
Продуктовую готовность не объявлять без достижимого UI и оставшейся матрицы.

### Результат текущей сверки

PARTIAL_ACCEPTANCE: подтверждены локальные исправления ниже; весь заказ/оплата
не готов к пользовательской приёмке. Это проверка выбранного WIP, не повторный
аудит всего Market и не новая сертификация всех исторических PASS.

- Исправлен доступ к payment-options/card-payment чужого филиала внутри той же
  клиники. Проверяются активное членство и buyerBranchId; общеклинический доступ
  без branchId сохранён. Повтор платежа после перевода сотрудника в другой филиал
  также запрещён. До исправления три новых unit cases падали, после проходят.
- Исправлена типизация nullable agreedProposalSnapshot при клонировании заказа
  в workspace-list-volume E2E: SQL NULL передаётся через Prisma.DbNull. Проверки
  пагинации не ослаблены; browser suite заново не запускался.
- Исправлена устаревшая формулировка V09: действуют три варианта оплаты клиники
  по решению 21.11, исторический личный checkout не возвращается.
- Готовые proposal services/controller/client/timers сохранены; исторический
  отчёт 17.11 дополнен актуальным состоянием. UI, рабочая БД и dev не изменялись.

Новые проверки 22.11:

| Проверка | Результат / граница |
| --- | --- |
| vitest: order-payment.spec.ts, order-proposal-rules.spec.ts, order-proposal-payment.spec.ts, payment-session-replay.spec.ts | PASS, 33 теста / 4 файла |
| db:test → vitest order-payment.postgres.spec.ts | PASS, 1 составной тест; isolated dentmarket_audit_20260914. Tenant/branch/reassignment, race/replay, rollback, большие точные суммы, сохранение данных при upgrade. Провайдер подменён, реального списания нет |
| npm run typecheck --workspace=@marketplace/api | PASS; лог .tmp/order-payment-acceptance-20261122/api-types.log |
| npm run typecheck --workspace=@marketplace/e2e | PASS; лог .tmp/order-payment-acceptance-20261122/e2e-types.log |
| Browser, screenshot/computed styles, desktop/mobile/RU/KK, live PSP | NOT_RUN: минимальная проверка backend; canonical cards намеренно пусты. UI acceptance отсутствует |
| Full E2E/build/release/CI | NOT_RUN по текущему ограничению пользователя; старый CI main не доказывает локальный WIP |

Diff hygiene: git diff --check PASS. Сравнение SHA256 с baseline из 721 локального
пути подтвердило сохранность остального WIP: изменены три payment файла,
два scoped evidence и OPEN_QUESTIONS; отдельно изменена ранее чистая E2E-фикстура.
После сравнения дополнен текущим результатом PRIMARY-SESSION checkpoint.
HEAD main4476d910 неизменен; commit/push/deploy не выполнялись.

Результаты относятся к текущим исходникам/схеме/fixtures. Перезапускать затронутые
проверки после изменения их inputs; не повторять весь набор только из-за чтения
или обновления документации. Branch fix покрывает новый OrderPaymentService,
а не автоматически все существующие платёжные endpoint-ы.

### Остаток заказа и оплаты по действующему ТЗ

Это трассировка существующего roadmap, не второй backlog. «Есть» означает
найденный код, а не полную приёмку. Порядок — зависимости П04 → П06 → П07/08;
интерфейс и проверки добавляются вместе с соответствующим поведением.

| № / требование | Что сохранить | Что осталось / тип пробела |
| --- | --- | --- |
| 1. П04, согласование | Schema, versioned snapshots, service/HTTP/client, audit/outbox, 24ч/12ч timers, guards оплаты | Реализовать UI поставщика и клиники: полное предложение и diff, принятие целиком/обсуждение/отмена, запрос/отзыв изменения, подтверждение неизменных условий. Проверить supersede, version/race/replay, таймеры и восстановление через настоящий API |
| 2. П05/П28, условия до оплаты | Проверка offer/warehouse, supplier delivery/PICKUP snapshot, блокировка Platforma без гарантии | Довести quote/адрес/ПВЗ/срок/упаковку/источник и свежесть; окончательные две суммы до первой оплаты, expiry и явное согласие на diff. Отсутствие доставки в исходном checkout не означает бесплатный самовывоз. V13/V33–34 — внешние условия/открытые правила |
| 3. П06, оплачиваемые части | Existing payment allocations и точная арифметика | Довести согласованные количества, деньги, остаток и независимую готовность каждой части; доказать отсутствие двойного покрытия, stockout/race/rollback и UI частей. Текущая whole-order allocation сама по себе этого не закрывает |
| 4. П07, новый P1 | Счёт, ручное заявление/подтверждение перевода и исторические заказы | Реализовать 7 дней от счёта без доплатёжного резерва, optional proof, late/stockout/recovery и upgrade старых обязательств. Нынешние reserve guards и новый 30-минутный reserve при принятии proposal не являются новым P1 |
| 5. П08, оплаченная неотгруженная часть | Reduction/request/refund основы | Принять весь специальный запрос/hold/отзыв/решение/обязательство возврата, независимую отгрузку остальных частей, gifts/доставку и гонки shipment/refund. Найденные handlers не переписывать без воспроизведения |
| 6. П10, три способа оплаты | Новый order-payment API, buyer=clinic, provider/merchant guards, idempotent session, компонент выбора | Подключить к достижимому согласованному заказу. Проверить все входы и повтор: роли/tenant/branch, stale version, запрет смены способа после unknown, возврат из банка, decline/cancel/late/webhook/reconcile. Реальные capabilities и receipts банка отсутствуют в этой приёмке |
| 7. П10/П28–29, деньги доставки | Раздельная товарная/доставочная сумма, supplier payable calculation | Для Platforma довести отдельный платёж Platforma, отдельные статусы/получателей и создание платной перевозки лишь после обеих оплат и готовности. После оплаты товара цена доставки фиксирована; V13 остаётся prerequisite |
| 8. П11–12, возврат и ошибочные деньги | Manual refund/return/recovery основы | Принять реальный полный/частичный refund по исходной операции, overrefund/replay/late/закрытую карту/dispute; доставочные расходы по основанию. Довести обращение для исправления ложного подтверждения без фиктивного возврата и бухгалтерский след |
| 9. П29, исполнение | Shipments, receipt, discrepancy/resupply, tracking основы | Принять партии/количества/методы/передачу/частичную приёмку/недостачу/возврат и ошибки трекинга в UI обеих сторон. Реальный carrier handoff/failure/recovery не доказан тестом оплаты |
| 10. П30–32, документы | GENERATED invoice, версии/налоговые snapshots и signing основы | Принять сумму товара+доставки, стороны buyer≠payer, привязку к принятой версии, неизменность старых документов, двусторонние bytes/hash, исправления и возвратный комплект. Нужны профильные внешние формы/ЭЦП |
| 11. R7.3, карточки заказа | Shell/design system/domain handlers; пустые canonical routes как действующее решение владельца | Реализовать заново содержимое стадий в рамках отдельной UI реализации; не возвращать отвергнутый экран. Принять достижимый цикл desktop/mobile, RU/KK, keyboard, loading/empty/error/recovery, input retention; исправить актуально воспроизведённые переходы checkout/reorder |
| 12. R4/R7, зависимая приёмка | Существующие focused/PG тесты и новое исправление branch scope | Завершить проверки boundary всех payment entry points и UI conflict recovery. В частности, pending ref в OrderPaymentChoice сохраняется после ошибки: проверить stale-version → refresh → retry отдельно от unknown; не сбрасывать idempotency вслепую. Это непроверенный сценарий восстановления, не закрытый PASS |
| 13. R8–9, поставка | Изолированные тесты и сохранённый WIP | После завершения вертикалей собрать согласованную revision/schema/env матрицу, migration/upgrade, целевой реальный цикл и затем разрешённую общую приёмку/CI. В этой задаче не публиковать смешанный WIP и не запускать CI |

Исторические дефекты текущего ORDER-CYCLE checkpoint не закрыты этой проверкой:
PDF разрывает «НЕ ПОДПИСАНО», межгородские остатки, отсутствие явного выбора
метода/количества отгрузки, RU-тексты/потеря locale в KK, восстановление после
cancel/reorder с acceptedQuantity=0 и ошибка пустого tracking. Их нужно адресно
воспроизвести на новом достижимом UI/актуальном PDF, исправить сохранившиеся;
старый FAIL не превращается в PASS от теста другого сервиса.

Решения/внешние входы не переоткрываются: покупатель клиника и три способа уже
выбраны. Остаются V02 (под заказ), V05 (компенсация своими средствами), V09
(договор/capabilities банка), V12 (применимые возвраты), V13 (гарантии/замена
перевозчика), V33–34 (authority/freshness), профильные документарные/налоговые
условия. Это входы из OPEN_QUESTIONS, не требование ответить на все сейчас.

За пределами этой выборки полный остаток Market сохранён в
[плане до пилота](../../MAIN_ROADMAP_TO_PRODUCTION_2026-10-06.md): допуск/доступ,
каталог и источники; закупочные функции/ERP/AI/CRM; промо/trust/уведомления;
10% комиссия/агенты/финпанель; оператор/data requests; native iOS/Android/mobile
EDS; общая эксплуатационная приёмка. Они не сняты с ТЗ и не перепроверены этой
узкой приёмкой заказа/оплаты.

Следующий конкретный шаг: связать существующий proposal API с новым содержимым
двух карточек для одного полного пути «предложение поставщика → diff клиники →
принятие → доступ к оплате», сохраняя блокировку Platforma без гарантии. До
денежного расширения частей отдельно закрыть П06; готовый backend не переписывать.

### Исторический scope и результаты 21.11 (не новая приёмка)

Status: IMPLEMENTED / VISUAL_ACCEPTANCE_BLOCKED. Owner decision 21.11.2026.

Prior result: clinic home quick links removed (8118cf7d). New evidence: owner
rejects standalone personal shopping and context switching. Minimal delta:
remove that active flow; buyer remains the clinic; choose corporate acquiring,
corporate bank transfer or individual acquiring only in an agreed order's payment
section. Identity/profile functions unrelated to shopping remain available.

Scope: public catalog, login, clinic shell/cart, retired personal cart API/client,
order payment contract and UI. Historical migrations/data are preserved. No live
bank calls or production deployment. Existing unrelated dirty work is preserved.

Risk: high (auth context, tenant access, payment concurrency and idempotency).
DoD: no personal purchase route/API/context; stale browser mode cannot affect
clinic purchases; payment choice cannot change buyer, allow unagreed orders,
cross tenants or duplicate payment. Provider availability remains enforced.

Checks: focused auth/catalog/retired endpoint/payment contract and service tests,
dependent payment/workflow suites, core-contract, disposable PostgreSQL,
runtime-split, API and affected frontend types/build; targeted browser RU/KK,
desktop/mobile, keyboard, loading/error/recovery and screenshots/computed styles.
No tests mutate the working marketplace database.

Skills: commerce-domain, review-access, review-frontend, run-verification;
Anti Slop during with UI/human/copywriting modules. Apply existing Fluent controls
and tokens, labelled keyboard-operable payment choices, explicit pending/error
recovery, and no new purchase-context controls or adjacent redesign.

## Results, 21.11.2026

Implemented: retired personal shopping routes, controllers, contracts, session
switching and selector. Clinic remains the buyer. The agreed order's Payment
section offers CORPORATE_CARD, BANK_TRANSFER and PERSONAL_CARD; card payer type
does not change the organization or navigation. Card availability requires a
configured active provider/merchant; no live acquiring transaction was performed.
Historical data/migrations and unrelated personal profile functions are retained.

PASS: focused payment service 16 tests; final payment/session replay/adapter/auth
25 tests; dependent payments, documents, workflow and identity 97 tests; resolver
and document reference 5 tests; header 11; auth/login 34; final UI payment/session
10; clinic entry 3; schemas 6; API client 1. Logs: `.tmp/clinic-payment-*.log`.
Final API typecheck PASS. An import.meta incompatibility in the new PostgreSQL
test was corrected to the API workspace-relative migration path and rechecked.
Final unified Next production build/types PASS (`go_live`, isolated output,
`.tmp/clinic-payment-20261121/build.log`, exit 0). UI/client types and scoped lint
PASS before the final test-path correction; that correction changes no UI.

PASS: full verify:postgres on disposable dentmarket_audit_20260914, including
404 responses from retired personal shopping endpoints. New focused PostgreSQL
test rerun PASS after fixture/path correction: migration upgrade preserves legacy
values, permissions and tenant denial, concurrent payer selection, stable replay,
outbox failure rollback, cross-order idempotency conflict, amounts above 2^53.
Final log `.tmp/clinic-payment-order-pg-final.log`; earlier fixture failure is
retained in `.tmp/clinic-payment-order-pg-attempt1.log`.

PASS: core contract verifier with latest API build/new endpoints
(`npm run db:test -- exec -- node scripts/verify-pilot-backend.mjs --contract-only`,
`.tmp/clinic-payment-core-contract-final.log`); runtime-split smoke
(`node scripts/verify-runtime-split.mjs`, `.tmp/clinic-payment-runtime.log`).
Prisma validate initially lacked DATABASE_URL; rerun through db:test PASS
(`.tmp/clinic-payment-prisma-validate.log`). Git diff --check PASS.

Owner explicitly approved working DB migration and dev restart. Verified exact
target 127.0.0.1:5432/marketplace, backed up to
`.tmp/clinic-payment-20261121/before-clinic-payment.dump` (pg_restore list readable;
no restore drill claimed). Applied only pending migration
20261121190000_clinic_order_card_payment. Before/after business-table fingerprints
match; `.tmp/clinic-payment-20261121/dev-migration-result.json` records preservation.
Dev restarted from canonical source, API 4012/web 3000, owned exec session 13757,
log `.tmp/clinic-payment-dev.log`: unified ready and HTTP 200.

## Remaining acceptance / publication

Browser verification blocked: Chrome inventory sees dev tab and initially showed
the cabinet loader, but subsequent AX reads failed with Debugger unattached.
After reading documented troubleshooting, refreshing tab inventory/rebinding and
trying documented DOM snapshot also failed. No bypass used. No new screenshots,
computed styles, keyboard/mobile or RU/KK visual PASS claimed. Next step: restore
the extension's page access, then verify home/catalog and agreed-order payment
choices in the real UI without submitting a real payment. Automated UI checks
cover selection, failures/retry and retained clinic context but do not replace
this browser acceptance. Stop repeating the same failed browser attachment.

No commit/push: required visual gate remains incomplete, and new payment code
depends on preexisting uncommitted order-proposal implementation/schema fields
(including untracked order-proposal-payment.ts). Those changes are not owned by
this task and were not staged or published. Checkout remains main at
8118cf7d8f4bba1f0fe15d8e0ddb0ab9ca83102c; unrelated WIP preserved. No CI run claimed.
After visual recovery, review dependency ownership and a coherent outgoing diff
before publication; do not silently include unrelated WIP.
