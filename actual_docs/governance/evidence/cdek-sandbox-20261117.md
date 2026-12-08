# СДЭК: песочница и блок доставки в заказе

> Уточнение18.11.2026: прежний вывод об отсутствии созданных накладных опровергнут
> поиском по im_number. Найдены все четыре заказа с другими UUID. Исторические
> ответы INVALID ниже сохранены; актуальная матрица и исправление вывода —
> [расширенная проверка](cdek-api-capabilities-20261118.md).


## Scope и проверки

Продолжение после owner «приступай», baseline main46d65a7b: существующие
PVZ/lifecycle и41тест → пробел HTTP ролей и browser success; один parcel,
нет черновика → минимальная добавка UI и изолированная проверка.
Scope: HTTP buyer/supplier permissions, управляемый имитатор без внешних POST,
черновик текущей вкладки (session/org/order,8ч),1–20мест, сохранённые параметры
и время статуса. Skills integration-reliability/frontend/verification и antislop
during,human/layoutmobile/copywriting. Паспорт: существующий order shell,
Fluent Dm controls44px/radius8px,body14px,space16/24,семантические цвета;
ENERGY1/RHYTHM1/MOTION1. Общие стили/геометрия не меняются, ассеты не нужны.
Требования: ввод сохраняется при ошибке; restored quote не даёт создать без
перерасчёта; подписи/keyboard/focus; все грузовые места доступны на390px.
Проверки: targeted UI/storage tests, HTTP auth, simulator flow, final types/build,
lint/UIcontract, browser screenshot/styles desktop/mobileRU/KK, diff/links.
Backend domain/schema не меняются; ранее подтверждённые PG/runtime сценарии
не переписываются. Новый внешний create запрещён текущим scope.
Budgets: probe2мин,server5мин,build/test20мин. Owner подтвердил изменение
разрешений запуска: разрешён один повтор web3098 с тем же назначением.

Продолжение 17.11 после 7d45a37d (CI и Security PASS): существующий расчёт
подтверждён → не хватает ПВЗ и сохранённого sandbox lifecycle → добавляются
ПВЗ, одно тестовое отправление на заказ, получение статуса и отмена.
Production и договорная цена не включаются. Данные контактов/товара фиксированные
синтетические; API не принимает реальные контакты. Запись перед внешним вызовом,
неопределённый результат восстанавливается чтением, без повторного POST.
Риск: дубликаты/tenant/потеря ответа; DoD: schema+adapter/service regressions,
Prisma validate/upgrade и PostgreSQL concurrency, API/web types/build, runtime,
живой sandbox lifecycle и UI desktop/mobile RU/KK, diff/link/secret checks.
Навигация и Fluent geometry сохраняются; shared controls, явные тестовые действия,
loading/error/recovery и полный адрес ПВЗ с переносом. Те же skills и dials ниже.
Незавершённые foreign schema/commerce/proposal hunks сохраняются отдельно.

Поручение владельца 17.11.2026: подключить песочницу и разрабатывать модуль
доставки на странице заказа Market без перехода в ЛК СДЭК.
До задачи: внутренняя логистика без адаптера СДЭК → подтверждены официальный
учебный API и отсутствие ключей в ЛК → отдельный sandbox adapter и блок заказа.
Baseline main c2b04d49631e9f730e44d11e41963b95d17bb258; существующие изменения
commerce/payment/schema и audit evidence не принадлежат этой задаче.

Первый проверяемый сценарий: доступ участника к своему заказу, поиск городов,
расчёт учебных тарифов по грузовым местам, выбор варианта внутри Market.
Учебный расчёт не меняет коммерческие условия, не открывает оплату и не создаёт
реального отправления. Production activation и юридическая гарантия цены открыты.
Отдельные тестовые credentials берутся из официального SDK, не из боевого ЛК.

Риск: tenant isolation, утечка credentials, ошибочное представление учебной цены
как окончательной, устаревший ответ после изменения формы. Проверки: focused
schema/adapter/access/client/UI regressions; types/build затронутых пакетов;
runtime-split; targeted browser desktop/mobile/keyboard и screenshot review;
diff hygiene. Проверка sandbox только на синтетическом маршруте, без контактов
из ЛК и без реальных отправлений. Завершение: результаты и ограничения ниже.

UI: skills market-review-frontend, market-build-integration-reliability,
market-run-verification, antislop (during, persisted owner preference), human,
copywriting, layoutmobile. Существующий Fluent UI, controls44px, body14px,
card12px, spacing16/24px; component-contract market-components-v1 и
semantic-light platforma-semantic-light-v1. Аналог: offer-delivery-editor.tsx;
маршруты /clinic/orders/[id] и /supplier/orders/[id], общий order-detail.tsx.
Сохраняются shell/tokens. Поля с подписями, LoadingState, ввод сохраняется при
ошибке, учебные результаты явно отделены от суммы заказа. Direction: рабочая
форма Market для клиники/поставщика, ENERGY1/RHYTHM1/MOTION1. Исходная страница
и изменённый runtime осмотрены через Chrome extension, без изменения общего дизайна.

## Результаты

LOCAL_PASS первого сценария. Полная интеграция R5.1 остаётся открыта.

- Внешний sandbox: OAuth, справочник KZ и 12 тарифов для Алматы → Караганда,
  упаковка 1000 г / 20×20×10 см. Запрос валюты `2` (KZT); точные minor units.
  Receipt: `.tmp/cdek-sandbox-20261117/live-receipt.json`, 17.11.2026 09:55 UTC.
- 29 focused tests PASS: adapter 12, controller 4, schema 8, client 1, UI 4.
  Команды: workspace vitest run соответствующих `cdek-sandbox*.spec.ts`;
  web `vitest run app/workspaces/cdek-sandbox-panel.test.tsx`.
  UI повторно PASS после исправления длинного тарифа и заголовка ошибки.
- HTTP на отдельном API: свой заказ 200, без сессии 401, чужой заказ 404,
  подмена организации 401, нет `delivery.view` 403, неверная упаковка 400,
  восстановленные права 200. `.tmp/cdek-sandbox-20261117/http-receipt.json`.
  Изменялось только право созданной для проверки роли в disposable DB, восстановлено.
- Builds schemas/api-client, API typecheck и Nest build PASS. Первый wrapper
  API build остановлен EPERM при замене используемой Prisma DLL; generated
  schema сверена с source без различий кроме форматирования, повторён Nest build
  с существующим клиентом. Ошибка порядка OpenAPI import обнаружена runtime-проверкой,
  исправлена; повторные build и `verify-runtime-split.mjs` PASS.
- Next production build/types PASS после финальной UI-правки, отдельный артефакт
  с `NEXT_PUBLIC_CDEK_SANDBOX=true`, API 4098, web 3098. Scoped ESLint и
  `npm run verify:ui-contract` PASS (лог `ui-contract.log`).
  Логи: `.tmp/cdek-sandbox-20261117/{api-build-recheck,web-build-final,lint-final}.log`.
- PostgreSQL integration script PASS на разрешённой disposable DB, после build
  prerequisites; рабочая база и заказы не изменялись. Лог `postgres.log` там же.
  Базовые foreign WIP не включаются в результат этой задачи.

## UI delivery gate

Chrome: supplier order, нормальный вход тестовой учёткой; desktop 1536 px,
mobile 390×844, tablet 768×1024. Скриншоты получены и визуально осмотрены
в инструменте: геометрия, длинный тариф, пустой поиск, ошибка, RU/KK.
Горизонтального overflow на desktop/mobile нет; кнопка 44 px, input wrapper
43.6 px (масштабирование), текст 14 px; shared Fluent controls без overrides.
Длинный выбранный тариф дополнительно выведен с переносами, цена видна на телефоне.

PASS: поиск с различением регионов, LoadingState города/расчёта, пустая Астана,
валидация до API, выбор тарифа, сброс тарифа при изменении упаковки, Enter/Tab и
видимый keyboard focus. После контролируемой остановки только task API ввод
сохранился, показана безопасная ошибка; после запуска повтор вернул тарифы.
Сумма тестового заказа не изменилась. KK labels/validation проверены на 768 px.
Диалоги и focus return N/A: модуль диалогов не добавляет. Клиника использует тот же
order-detail и компонент; отдельный browser login клиники не выполнялся.
Внешние названия тарифов приходят на русском из API; перевод перевозчика не заявлен.

## Граница первого результата (до продолжения)

Выбор тарифа локальный, в заказ не сохраняется. Форма — одно место, API — до 20.
Конкретный ПВЗ/адрес, sandbox booking/cancel/tracking и сохранённые условия доставки
ещё не реализованы. Production блокируется, реальные отправления не создавались.
Юридические условия фиксированной цены и договора остаются V13 OPEN.
Результат не означает production acceptance или завершение R5.1.

Оставлен локальный просмотр на 3098 с API 4098 и отдельной синтетической учёткой.
Credentials лежат только в ignored локальном файле. Исходный Market 3000 не остановлен.
Повтор проверок нужен при изменении adapter/контрактов/доступа/UI или окружения;
неизменённые результаты сохраняются. Публикация и CI сообщаются отдельно после
task-only diff review; в этом документе они не заявляются заранее.

## Продолжение 17.11: ПВЗ и sandbox lifecycle — BLOCKED

Baseline main7d45a37d; его CI и Security проверены SUCCESS. Новые изменения
ниже пока локальные, не опубликованы и не имеют нового CI.

Реализованы KZ ПВЗ по городу/назначению, выбор ПВЗ–ПВЗ, отдельная таблица
CdekSandboxShipment, запись до POST и audit в той же транзакции. Один запрос
на заказ; повтор с теми же параметрами возвращает сохранённый результат,
изменённые параметры/цена дают409. Контакты и товар синтетические.
Создание/отмена — только поставщик с shipment.manage; оба участника читают
и обновляют статус. UNKNOWN сверяется по стабильному номеру, CAS защищает
от запоздалых ответов и повторного DELETE. Принятие отмены не равно её завершению.
Деньги/оплата/товарные отгрузки не меняются, production guard сохранён.

### Проверки продолжения

- 41 focused test PASS: adapter15, controller4, schemas10, client2, UI9,
  PostgreSQL lifecycle1 (несколько сценариев в одном изолированном тесте).
  UI9 повторены после финального сброса ошибки при выборе ПВЗ.
- PostgreSQL lifecycle: tenant/buyer denial, reprice/PVZ conflict, concurrent
  create/replay, stale refresh против cancel, rollback при отказе audit,
  потеря ответа create/cancel, восстановление без повторного POST.
  Обнаружен сдвиг timestamp из-за timezone DB; исправлен ISO::timestamp,
  повтор PASS включая проверку близости UTC. Исходный FAIL сохранён.
- HTTP10 PASS: анонимные read/refresh/cancel401, чужие read/create/refresh/cancel404,
  лишние контакты400, свой read200, cancel отклонённого отправления409.
  Эти проверки не вызывали внешние записи. Browser supplier flow отдельно;
  новые HTTP buyer/permission-denial не проверены отдельной сессией,
  supplier/buyer/tenant ограничения покрыты PostgreSQL, общая auth boundary
  проверялась первым результатом. Не выдаётся за новую полную HTTP-приёмку ролей.
- Prisma validate PASS; новая migration применена только в разрешённой disposable
  dentmarket_audit_20260914. Полный verify-postgres-integration PASS,
  без рабочих migrations/заказов. Набор включает существующий чужой WIP;
  он не становится частью этой задачи или её публикации.
- Schemas/client builds, API types, Nest build, финальный Next build PASS.
  runtime-split и UI contract PASS, финальный scoped ESLint PASS.
  Логи `.tmp/cdek-lifecycle-20261117/`: adapter-recheck.log, unit-api.log,
  pg-focused-final.log, postgres.log, api-types-final.log, api-build-utc.log,
  web-build-final.log, runtime-final.log, ui-contract.log, ui-final.log,
  lint-final.log; HTTP receipt http-access.json.

### UI: проверено и остаётся

Через Chrome extension осмотрены скриншоты desktop и390×844 RU/KK:
ПВЗ/длинные адреса, выбор и валидация, сохранённый REJECTED после reload,
отсутствие дубликатной формы и отмены отклонённого отправления. Mobile overflow
нет; клавиатура и видимый focus проверены. Общая Fluent геометрия сохранена.
Создание и отмена успешного отправления не проверены в браузере из-за внешнего
INVALID. В unit UI покрыты busy/recovery/двойное действие/подтверждение отмены.

Найдено: сообщение о незаполненных ПВЗ сохранялось после выбора. Исправлен
сброс ошибки, UI9 и финальный build PASS. Повторный запуск web3098 отклонён
политикой exec-инструмента (blocked by policy); обход не выполнялся.
Поэтому browser acceptance именно финальной правки UNVERIFIED, не PASS.
Предыдущие скриншоты не выдаются за проверку этой правки.

### Внешний блокер и следующий шаг

OAuth/города/тарифы/ПВЗ работают; все три создания дали HTTP202/ACCEPTED,
затем INVALID/400 Bad Request без детализации:

1. KZ ALM1→KAR1: d8112720-6180-453f-9bd8-f17e5ee92055.
2. KZ после сверки с актуальным OpenAPI и удаления старых currency-полей:
   d39432cd-886c-47d7-9592-02b9b8aff325.
3. Контроль РФ SPB55→NSK23: f8fdf100-77e1-4c4b-bbb9-49de58bc4631.

Причина не установлена. После трёх попыток новые POST остановлены.
Результаты/время и вопросы собраны в
[черновике обращения](../../integrations/cdek-sandbox-support-draft.md), не отправлен.
Нужны диагностика UUID со стороны СДЭК или рабочий подтверждённый payload/
учебный аккаунт. После новых входов проверить create→tracking→cancel;
до этого внешняя готовность и R5.1 не закрыты. Юридические вопросы без изменения.

Рабочее дерево main, task-only commit/push не выполнены: обязательные live/UI
проверки не завершены. Чужие proposal/schema/docs hunks сохранены.
API4098 (owned session84442) оставлен для чтения тестового результата;
web3098 остановлен перед последней сборкой, повторный запуск заблокирован.
Исходные процессы пользователя не останавливались. Продолжение: новые данные
СДЭК и разрешённый запуск, повтор только затронутых проверок, diff review,
task-only commit/push при выполнении обязательных gates.

## Черновик, несколько мест и дополнительные проверки — LOCAL / UI BLOCKED

Продолжение по явному «приступай», baseline46d65a7b. Этот HEAD добавлен другой
задачей; её изменения не включаются в CDEK-результат. Предыдущий lifecycle WIP
сохранён. Сервис/API/migration в этой части не менялись.

Реализованы:

- Черновик текущей вкладки с ключом session/org/order и TTL8ч. Города, строковый
  ввод1–20мест, выбранный код тарифа и ПВЗ переживают reload. Действующий quote
  не сохраняется: обязательны новый расчёт и явный выбор тарифа; сохранённые
  ПВЗ сверяются с новым справочником. Изменение параметров сбрасывает тариф/ПВЗ.
- Недоступный sessionStorage не стирает ввод, показано предупреждение.
  Отсутствующий sessionId отключает сохранение, не создаёт общий ключ.
- Добавление/удаление мест в форме, минимум1/максимум20, отдельная проверка
  каждого места. В карточке видны места, учебная сумма и время обновления.
  Полная история событий пока не добавлена в UI; backend audit остаётся.

Новые результаты:

- UI/storage17tests PASS, `ui-drafts-final.log`: восстановление строкового ввода,
  scope ключа, TTL/corruption/oversize/дубликаты id,1–20мест, stale quote запрещён
  до пересчёта+выбора, storage failure, сохранённые lifecycle interactions.
  Первый прогон3FAIL: старая fixture не содержала обязательный updatedAt для
  нового отображения времени; fixture приведена к контракту, повтор PASS.
- HTTP13 PASS, `http-roles-receipt.json`: отдельная buyer-сессия read/refresh,
  запрет create/cancel даже с shipment.manage; supplier без shipment.manage
  create/cancel403, read/refresh разрешены; без delivery.view все четыре403;
  восстановленные права200. Изменялись только task fixture grants в disposable
  DB, восстановлены finally. Ни одного внешнего POST/DELETE отправления.
- Живая sandbox read-only matrix7 PASS, `read-only-matrix.json`: Алматы→Караганда,
  обратный маршрут,2места,20мест,лёгкая упаковка; каждый расчёт вернул12тарифов,
  KZT,целые minor units,payable:false. ПВЗ10Алматы/2Караганда, город/адрес сверены.
  Новые создания не выполнялись, прежние3INVALID не повторялись.
- Финальные Next build/types PASS, `web-build-drafts-recheck.log`.
  Первый build обнаружил optional sessionId: исправлено сохранение только с
  sessionId, повтор PASS. Scope ESLint PASS (`lint-drafts*.log`), UIcontract
  PASS478files (`ui-contract-drafts.log`), diff/secret-values/local-links PASS.
  PostgreSQL/runtime первого lifecycle не перезапускались: domain/schema/API
  здесь не менялись; новые auth-проверки прошли на действующем API4098.

Подготовлен loopback4099 имитатор, только для fixture order, с сохранением
статуса в памяти, сценариями quote failure/reprice/lost create/refresh failure/
cancel pending. Внешние CDEK mutations не проксируются; остальные записи,
кроме login/auth, запрещены. Это test harness, не новый provider mode продукта.
Файл `.tmp/cdek-lifecycle-20261117/ui-simulator.cjs`, control/receipt рядом.
Имитатор запущен (owned session83033); browser flow через него НЕ ВЫПОЛНЕН.

Owner подтвердил изменение разрешений, поэтому выполнен один повтор запуска
web3098 после финального build. exec снова отклонил next start: `blocked by policy`,
без подробного основания. Owner просил выполнить самостоятельно; обход/смена
канала и повтор без изменённых условий не выполнялись. Последняя часть UI,
включая черновик/несколько мест/геометрию/focus и successful simulated lifecycle,
остаётся NOT_RUN в браузере. Старые screenshots не являются её приёмкой.
Сборка и unit tests не заменяют UI gate; это не готовый UI-результат.

Следующий шаг: разрешённый запуск собранного web3098 с INTERNAL_API_URL на
локальный4099; browser desktop/mobileRU/KK, reload draft, ошибка/recovery,
create→tracking→cancel на имитаторе, screenshots/styles. Затем task-only review
и commit/push при необходимых gates. Внешний create/cancel остаётся отдельно
BLOCKED и не подтверждается имитатором. Обращение в СДЭК не отправлять по
решению владельца. Нового commit/push/CI нет, production/legal без изменений.

## 2026-11-18 — server-origin sandbox comparison: SSH blocked

Owner authorized one controlled sandbox creation from the existing Market server.
Prior result: three local ACCEPTED -> INVALID/400 attempts. Changed input:
server-origin egress; retain synthetic KZ payload, use one new order number.
No production writes/deploy/config changes or CDEK contact authorized/attempted.
DoD: authenticate known host, one sandbox POST then bounded GET reconciliation,
compare final status with prior receipt. Probe timeout 15s; no blind POST retry.
Canonical root/main HEAD46d65a7b; existing dirty scope preserved.
Old checkpoint SSH target timed out. Current domain A record points to a changed
address; SSH22 there also timed out before authentication, using strict saved
host-key checking. HTTPS HEAD returned401 with limited-test-stand header:
web ingress reachable, server shell not reached. No sandbox request sent.
Requested current SSH address/port or required VPN from owner. Next: verify
changed connection details, then run the authorized isolated synthetic probe.

Owner explicitly authorized asking chat «Менеджер» for access details. Its reply
confirmed last successful access17Nov to current DNS host on22 with the existing
key, no HostKeyAlias, and dedicated outputs/vm-20261113/known_hosts. One corrected
strict-host-checking SSH attempt with15s connect timeout also ended Connection
timed out before authentication. No remote command executed, no CDEK call sent.
Current blocker is SSH transport reachability, not a proven credential problem.
Need current network/VPN/allowlist/SSH service diagnosis; no firewall or cloud
changes attempted, no further identical connection retries.

18Nov continued diagnosis: current workstation public egress differs from the
administrator /32. Live Yandex Cloud UI confirms target VM Running and attached
security group allows TCP22 only from the former administrator /32; current
source is not allowed. Historical13Nov UFW evidence has the same source filter;
current UFW cannot be inspected without shell. OS Login disabled and serial
console access forbidden in live VM overview. No rules/config changed. Restore
an approved source network or separately authorize a scoped access recovery;
do not assume changing cloud security group alone restores SSH.

## 2026-11-18 — server-origin sandbox comparison: INVALID reproduced

Owner requested test after SSH recovery was verified. Executed one synthetic
POST from platforma-kz-main via authenticated SSH with pinned host key. No
application deployment, production environment/DB writes, paid booking or
courier calls. Credentials were sent through encrypted SSH stdin, kept only
in process memory on remote host, and omitted from receipts.
Same sandbox account and KZ payload as local payload-check17Nov: type1,
tariff136, ALM1 -> KAR1, +77000000000 synthetic contacts, 1000g20x20x10,
one synthetic item cost1/payment0/quantity1. Only business payload difference:
new unique number. Remote diagnostic client uses Python urllib vs local Node
fetch; this is an origin comparison, not a bit-identical runtime experiment.
At11:28:05UTC (16:28:05 Asia/Qyzylorda): OAuth200; POST202 CREATE ACCEPTED.
GET200 at11:28:08UTC: CREATE INVALID, error400 Bad Request, no cdek_number.
UUID ab9b1aa0-f089-4edd-b6f8-8db0ea370b41;
number mkt-afbb5e1f-f4e5-42f8-a243-3f410ebe2872.
Local comparator UUID d39432cd-886c-47d7-9592-02b9b8aff325 had same terminal
INVALID/400 on17Nov. Thus cloud egress does not resolve this failure; exact
payload/account/provider validation cause remains unproven. Successful
creation/tracking/cancel and full delivery pipeline remain NOT_VERIFIED.
One POST only; no repeated creation after failure. SSH exit0; probe syntax PASS.
Local receipts .tmp/cdek-server-20261118/{intent.json,receipt.jsonl,probe.py}.
No CDEK message sent. Next: provider diagnostics by both UUIDs or documented
working payload/changed causal input before further creation attempts.
