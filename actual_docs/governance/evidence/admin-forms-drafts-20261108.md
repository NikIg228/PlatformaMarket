# Admin forms and correction drafts — 08.11.2026

Owner scope: fix Market forms/drafts locally while CRM release preparation runs separately; no deployment/publication, preserve unrelated work. Base `976e490a9b9a7a05b41e3c925c177190dda006bf`, canonical `main` checkout. Result: **FRONTEND_LOCAL_PASS** for FE-FORM-002 and FE-DRAFT-001. A08's backend notification recipient B039 remains outside this change and open.

## Behavior

- Organization creation no longer accesses React event.currentTarget after awaiting the API. Confirmed success remounts the form's Fluent inputs, clears their internal values, restores the default capability and focuses the first field. API failure preserves input; keyboard retry and Escape work.
- Attribute and role creation retain the form reference before awaiting. The existing refresh resets their forms after success. Reachable catalog attribute success/failure was browser-tested; the role handler shares the repaired pattern but has no separate browser claim.
- The correction queue stores only user edits. Refresh retains values and comments of still-pending IDs, including intentional empty input, removes processed IDs and uses current server proposals for unedited rows. A decision on A does not overwrite B. Failed decisions and failed post-success reloads retain recoverable edits.
- Existing Fluent components, CSS/tokens, layouts and copy are preserved. No backend/API/schema, permission, payment, provider, dependency or working-data change.

## Verification

| Check | Result |
| --- | --- |
| Targeted catalog view-model regression | 7 PASS |
| Entire admin unit suite | 14 files / 49 tests PASS |
| Admin and E2E workspace typecheck | PASS |
| Targeted ESLint, zero warnings | PASS |
| UI contract | 474 files, 5 policy tests PASS; no token/style drift |
| Admin production build + bundle verification | PASS |
| Unified web go_live production build, including TypeScript | PASS |
| Production browser `playwright.admin-forms.config.ts` | 6 PASS at 1440/390, browser locales ru-RU/kk-KZ |
| Local diff hygiene | PASS |

The browser tests use real application components and production assets, but intercept every API request with synthetic fixtures. Only local GET assets/pages reach the frontend; unplanned external requests/writes are blocked. This proves UI outcomes, not backend authorization, actual organization creation or supplier delivery. Existing admin copy is Russian even with kk-KZ browser locale; no new translation claim. Unrelated widgets deliberately return503 and are excluded from findings.

Covered: 409 creation failure preserves input; keyboard retry succeeds once; form clears and restores focus; attribute success; decision failure/retry; confirmed decision followed by failed reload and successful retry; neighboring draft/comment survival; blank approval denial; rejection and empty queue. Four desktop/mobile screenshots inspected. No broad UI redesign or unrelated screen audit.

## Initial failures and corrections

Baseline organization test failed at success feedback on unchanged source, consistent with the earlier FE-FORM-002 browser reproduction. The first diagnostic server used Webpack dev and hit a shared-package hot-reload parse error; stopped it and used the project's Turbopack dev mode. A diagnostic URL initially included unsupported admin `lang`; corrected the harness to the real route and browser locale. These setup failures are not product acceptance.

After the first code fix, the browser exposed Fluent input state surviving native reset; replaced it with a keyed React reset. A follow-up exposed lost focus after successful reset; restored first-field focus and proved Escape. Queue error messages are portalled by the existing shared feedback; corrected the test locator to the actual global toast. Final production run passed all6. Next start emitted the repository's standalone-output warning; production assets were served and tested; standalone packaging/deployment is not part of this frontend fix.

Commands/logs, earlier failures and screenshots: `.tmp/admin-forms-20261108/`, `output/playwright/admin-forms-drafts/`. Re-run after the go_live web build:

```powershell
node node_modules/@playwright/test/cli.js test --config apps/e2e/playwright.admin-forms.config.ts
```

Generated web next-env imports were restored to their pre-task contents after the build. Existing unrelated support screenshot and untracked artifacts preserved. No staging, commit, push, CI, server access or deployment. No task-owned browser/server remains.

<a id="b039-correction-notifications-20261212"></a>

## B039. Уведомление о решении по исправлению товара

12.12. До исправления два прогона воспроизвели: ноль уведомлений,
оба конкурирующих решения получили 201. Теперь событие содержит
поставщика из заявки. Решение записывается только для ожидающей заявки.
В PostgreSQL параллельное одобрение и отказ дали 201/409, одно решение,
одно событие и одно уведомление. Изменение товара проигравшей команды
откатилось. Повторная обработка каждого события не создала дубль,
другая организация получила 403. На ширине 390 px поставщик видит
решения в истории уведомлений.

`product-correction-notifications.spec.ts` и соседнее напоминание по заказу
2/2, целевые API 16/16, PostgreSQL catalog admission, типы E2E, сборка API
и ESLint прошли. Без деплоя.
