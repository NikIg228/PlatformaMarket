import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Locator, type Route } from '@playwright/test';
import PDFDocument from 'pdfkit';
import { offerPromotionFixture } from '../fixtures/offer-promotion';

type Actor = Awaited<ReturnType<typeof offerPromotionFixture>>['buyer'];

function syntheticPdf(summary: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument();
    const chunks: Buffer[] = [];
    pdf.on('data', chunk => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.text(summary);
    pdf.end();
  });
}

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });


const cases = [
  [0,0,false,'agreed refund'],
  [0,0,false,'correction first'], [0,0,false,'cancellation first'], [0,0,false,'concurrent'],
  [0,0,false],[6,0,false],[8,60000,true],[10,0,false],[0,60000,false],[6,60000,false],[0,10000,false],[6,80000,false],
] as const;
for (const [handed, actual, dispute, conflict] of cases)
test(conflict ? 'P12 x P08: ' + conflict : `P12: handed ${handed}, actual ${actual}, disputed ${dispute}`, async ({ page, browser, request, baseURL }, info) => {
  const units = conflict ? 3 : 10;
  const unitMinor = conflict ? 150000n : 1000000n;
  const invoiceMinor = String(BigInt(units) * unitMinor);
  const available = String(100 - units);
  const fixture = await offerPromotionFixture({ operatorOrderRead: true });
  const { db, buyer, supplier, operator, main, gift } = fixture;
  const orgs = [buyer.organizationId, supplier.organizationId];
  const scopedOrders = { buyerOrganizationId: buyer.organizationId, supplierOrganizationId: supplier.organizationId };
  const seller = await browser.newPage({ baseURL });

  async function api(actor: Actor, path: string, input?: object, expected = input ? 201 : 200) {
    const headers = { authorization: 'Bearer ' + actor.accessToken };
    const response = input ? await request.post('/api' + path, { headers, data: input }) : await request.get('/api' + path, { headers });
    const result = await response.json();
    expect(response.status(), `${path} ${JSON.stringify(result)}`).toBe(expected);
    return result;
  }
  async function grant(actor: Actor, codes: string[]) {
    const role = await db.role.findFirstOrThrow({ where: { organizationId: actor.organizationId } });
    const permissions = await db.permission.findMany({ where: { code: { in: codes } } });
    expect(permissions).toHaveLength(codes.length);
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: role.id, permissionId: permission.id })), skipDuplicates: true });
  }
  async function submit(page: Page, path: string, trigger: Locator, action?: string, expected = 201) {
    const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api' + path &&
      response.request().method() === 'POST' && (!action || response.request().postDataJSON()?.action === action), { timeout: 25_000 });
    await trigger.press('Enter');
    const response = await pending;
    expect(response.status(), `${path} ${await response.text()}`).toBe(expected);
    return { input: response.request().postDataJSON(), result: await response.json() };
  }
  try {
    expect(await db.$queryRaw`SELECT current_database() AS name`).toEqual([{ name: 'dentmarket_audit_20260914' }]);
    await db.organization.updateMany({ where: { id: { in: orgs } }, data: { commerceDataset: 'TEST' } });
    await grant(buyer, ['payment.view', 'delivery.view', 'organization.members.manage']);
    await grant(supplier, ['payment.transfer.confirm', 'payment.view', 'document.view', 'document.upload', 'delivery.view', 'shipment.manage', 'document.issue', 'organization.members.manage']);
    await grant(operator, ['document.view','payment.reconcile','support.ticket.view']);
    await grant(supplier, ['document.sign']);
    const setupRequisites = async (actor: Actor) => {
      const route = '/organizations/current/requisites';
      const before = await api(actor, route);
      const bankId = randomUUID(), periodId = randomUUID();
      const period = { id: periodId, status: 'VAT_PAYER', effectiveFrom: '2026-01-01', effectiveTo: null, reference: null };
      await api(actor, route, { expectedVersion: before.version, expectedOrganizationVersion: before.source.organizationVersion, idempotencyKey: randomUUID(), fields: {
        legalForm: 'LEGAL_ENTITY', bankAccounts: [{ id: bankId, bankName: 'Synthetic Bank', iban: 'KZ86125KZT5004100100', bic: 'FAKEKZXX', kbe: '17', currency: 'KZT' }],
        defaultBankAccountId: bankId, taxPeriods: [period],
      } });
      const next = await api(actor, route);
      await api(actor, route + '/confirm', { expectedVersion: next.version, expectedOrganizationVersion: next.source.organizationVersion, idempotencyKey: randomUUID(), acknowledged: true });
      return { current: (await api(actor, route)).current, periodId };
    };
    const vat = await setupRequisites(supplier);
    await setupRequisites(buyer);
    const taxSnapshot = {
      selection: { mode: 'TAXABLE', rate: '16', basis: null }, ruleId: 'KZ_STANDARD_2026_V1', source: 'EXPLICIT', defaultVersion: null,
      declaredAt: new Date().toISOString(), declaredById: supplier.userId,
      profile: { revisionId: vat.current.id, version: vat.current.version, organizationVersion: vat.current.source.organizationVersion,
        taxPeriodId: vat.periodId, status: 'VAT_PAYER', effectiveFrom: '2026-01-01', effectiveTo: null },
    };
    const offerIds = [main.id, gift.id];
    await db.offerPrice.updateMany({ where: { offerId: { in: offerIds } }, data: { amountMinor: String(unitMinor), taxSnapshot, vatRate: 16 } });
    const offers = await db.supplierOffer.findMany({ where: { id: { in: offerIds } } });
    for (const offer of offers) await db.productVariant.update({ where: { id: offer.productVariantId }, data: { saleUnitId: offer.saleUnitId } });

    const inventory = await db.inventoryBalance.findFirstOrThrow({ where: { offerId: main.id }, include: { warehouse: true } });
    const stock = async () => {
      const balance = await db.inventoryBalance.findUniqueOrThrow({ where: { id: inventory.id } });
      return [balance.quantityOnHand, balance.quantityAvailable, balance.quantityReserved].map(String);
    };
    expect(await stock()).toEqual(['100', '100', '0']);

    const cart = await api(buyer, `/buyers/${buyer.organizationId}/carts`, { currency: 'KZT' });
    await api(buyer, `/carts/${cart.id}/items`, { offerId: main.id, quantity: units });
    const cartState = await api(buyer, `/carts/${cart.id}`);
    const checkout = await api(buyer, `/carts/${cart.id}/checkout`, {
      expectedVersion: cartState.version, idempotencyKey: randomUUID(), deliveryRequest: { method: 'PICKUP' },
    });
    expect(checkout.supplierOrders).toHaveLength(1);
    const [order] = checkout.supplierOrders;
    const [line] = order.items;
    const path = `/supplier-orders/${order.id}`;
    const workflow = (actor = buyer) => api(actor, path + '/workflow');
    const send = (actor: Actor, input: object, status = 201) => api(actor, path + '/workflow', input, status);
    const command = async (action: string, fields: object) => ({ action, ...fields, expectedVersion: (await workflow()).version, idempotencyKey: randomUUID() });
    const readyAt = new Date(Date.now() + 3_600_000).toISOString();

    const proposal = await api(supplier, path+'/proposals', {action:'PUBLISH',expectedVersion:order.version,idempotencyKey:randomUUID(),reason:'Самовывоз по П12',
      proposal:{lines:[{lineId:line.id,sourceItemId:line.id,offerId:line.offerId,warehouseId:inventory.warehouseId,quantity:line.quantity,
        unitPriceMinor:line.unitPriceMinor,priceTerms:'',readyAt,giftForLineId:null}],
        delivery:{method:'PICKUP',address:inventory.warehouse.addressLine,readyAt},terms:'Учебный заказ'}});
    await api(buyer, path + '/proposals', { action: 'ACCEPT', expectedVersion: proposal.version, proposalId: proposal.proposalId, idempotencyKey: randomUUID() });
    const invoice = await api(supplier, '/documents/upload', {
      ownerOrganizationId: supplier.organizationId, supplierOrderId: order.id, kind: 'INVOICE', format: 'PDF', title: 'Тестовый счёт',
      documentNumber: randomUUID(), amountMinor: invoiceMinor, currency: 'KZT', fileName: 'synthetic.pdf', contentBase64: (await syntheticPdf('Synthetic invoice ' + units + ' x ' + unitMinor / 100n + ' KZT')).toString('base64'), requiredSignatureCount: 0,
    });
    await send(supplier, await command('ISSUE_INVOICE', { documentId: invoice.id }));
    expect(await stock()).toEqual(['100',available,String(units)]);
    await send(buyer, await command('REPORT_TRANSFER', { invoiceDocumentId: invoice.id, amountMinor: invoiceMinor, paidAt: new Date().toISOString(), comment: 'Тестовый перевод' }));
    const reported = await workflow();
    const confirm = await command('CONFIRM_TRANSFER', { claimId: reported.claims[0].id, receivedAmountMinor: invoiceMinor });
    const confirmation = await send(supplier, confirm);
    expect((await send(supplier, confirm)).eventId).toBe(confirmation.eventId);
    const paid = await workflow();
    expect(paid).toMatchObject({ order: { items: [{ acceptedQuantity: String(units) }] }, status: 'PAID', paymentStatus: 'PAID',
      paymentSummary: { confirmedAmountMinor: invoiceMinor, remainingAmountMinor: '0' } });

    expect(await stock()).toEqual([available,available,'0']);
    const route=path+'/workflow/transfer-corrections';
    const makeShipment = (quantity:number) => ({warehouseId:inventory.warehouseId,method:'PICKUP',recipientName:'Клиника',
      items:[{supplierOrderItemId:paid.order.items[0].id,quantity}],fulfillmentSteps:[]});
    let shipment = await api(supplier,path+'/shipments',makeShipment(handed || units));
    const transition = async (status:string) => {
      shipment=await api(supplier,'/shipments/'+shipment.id+'/transitions',{status,version:shipment.version});
    };
    for(const step of ['PLANNED','PACKING','READY']) await transition(step);
    if(handed){
      await transition('DISPATCHED');
      await send(buyer,await command('RECEIVE_SHIPMENT',{shipmentId:shipment.id,items:[{shipmentItemId:shipment.items[0].id,deliveredQuantity:String(handed)}]}));
    }
    const expired = actual === 10000 || (actual === 60000 && handed === 6);
    if (expired) {
      const due = new Date(Date.now()-60000);
      await db.supplierOrder.update({ where:{id:order.id}, data:{manualInvoiceDueAt:due,manualReviewUntil:due} });
    }
    const original=await workflow();
    const admin=await browser.newPage({baseURL});
    await admin.addInitScript(actor=>sessionStorage.setItem('dentmarket_admin_session',JSON.stringify({
      ...actor,activeOrganizationId:actor.organizationId,user:{id:actor.userId,displayName:'Оператор'},expiresAt:actor.accessTokenExpiresAt
    })),operator);
    await page.addInitScript(actor=>sessionStorage.setItem('dentmarket:buyer-session',JSON.stringify(actor)),buyer);
    const initSupplier = (p: Page) => p.addInitScript(actor=>sessionStorage.setItem('dentmarket:supplier-session',JSON.stringify(actor)),supplier);
    await initSupplier(seller);
    const open=async (p:Page, corrected=false) => {
      await p.goto(p===admin?'/admin?section=orders&orderId='+order.id:(p===page?'/clinic/orders/':'/supplier/orders/')+order.id);
      if (corrected && !handed && p!==admin) await button(p,p===page?'Статус перевода':'Проверить перевод').click();
      else if(p!==admin) await p.getByRole('tab',{name:'Оплата',exact:true}).press('Enter');
    };
    const panel=(p:Page)=>p.getByRole('region',{name:'Исправление перевода',exact:true}).first();
    const reason=(p:Page)=>panel(p).getByLabel('Основание решения');
    const proofBuffer = await syntheticPdf('Payment record '+actual);
    const prepareCorrection = async (p: Page) => {
      await open(p);
      await button(p,'Сообщить об ошибке в оплате').click();
      await panel(p).getByLabel('Фактически получено, ₸').fill(String(actual));
      await reason(p).fill('Уточнение по выписке');
      await panel(p).locator('input[type=file]').setInputFiles({name:'proof.pdf',mimeType:'application/pdf',buffer:proofBuffer});
    };
    const requestInCabinet = async () => {
      await prepareCorrection(seller);
      return submit(seller,route,button(seller,'Отправить на подпись'));
    };

    const dispatchBlocked = () => api(supplier,'/shipments/'+shipment.id+'/transitions',{status:'DISPATCHED',version:shipment.version},409);
    const cancellation = {
      action: 'REQUEST_RETURN', kind: 'PARTIAL_CANCELLATION', reason: 'Отмена одной единицы до выдачи',
      items: [{ orderItemId: paid.order.items[0].id, quantity: '1', condition: 'Товар не выдан' }],
      expectedVersion: original.version, idempotencyKey: randomUUID(),
    };
    const returnsTab = (p: Page) => p.getByRole('tab',{name:/^Возвраты/}).press('Enter');
    if (conflict === 'agreed refund') {
      const where = { supplierOrderId: order.id };
      const workflowPath = path + '/workflow';
      const receipt = await syntheticPdf('Synthetic refund 1500 KZT');
      const submitRefund = async (p: Page, label: string, action: string) => {
        const { input, result } = await submit(p, workflowPath, button(p,label), action);
        const actor = p === seller ? supplier : buyer;
        expect(await send(actor, input)).toEqual(result);
        if (action !== 'REQUEST_RETURN') {
          await send(actor, { ...input, expectedVersion: result.version, idempotencyKey: randomUUID() }, 409);
        }
        expect(await db.orderWorkflowEvent.count({ where: { ...where, action } })).toBe(1);
        expect(await db.outboxEvent.count({ where: { aggregateId: order.id, payload: { path: ['eventId'], equals: result.eventId } } })).toBe(1);
        return { input, result };
      };

      // Delay the actual POST in transit, before the open tab can refresh the form.
      const stale = await browser.newPage({ baseURL });
      await initSupplier(stale);
      await prepareCorrection(stale);
      let delayed: Route | undefined;
      await stale.route('**/api' + route, pending => { delayed = pending; }, { times: 1 });
      await button(stale,'Отправить на подпись').press('Enter');
      await expect.poll(() => Boolean(delayed)).toBe(true);
      await page.setViewportSize({ width: 390, height: 880 });
      await open(page);
      await returnsTab(page);
      await page.getByLabel('Причина обращения').selectOption('PARTIAL_CANCELLATION');
      await page.getByLabel('Количество для отмены, позиция 1').fill('1');
      await page.getByLabel('Причина и комментарий к возврату').fill(cancellation.reason);
      await submitRefund(page, 'Запросить частичную отмену', 'REQUEST_RETURN');
      await open(seller);
      await returnsTab(seller);
      await seller.getByLabel('Комментарий к решению о возврате').fill('Возврат за одну единицу');
      const approved = await submitRefund(seller, 'Согласовать частичную отмену и возврат', 'DECIDE_RETURN');
      const pending = delayed!.request();
      const correction = pending.postDataJSON();
      expect(correction).toMatchObject({action: 'REQUEST_CORRECTION', expectedVersion: original.version, actualMinor: '0'});
      await delayed!.continue();
      const response = await pending.response();
      expect(response?.status()).toBe(409);
      expect((await response!.json()).message).toContain('Заказ изменился');
      await stale.close();

      const agreed = (await workflow()).returns[0];
      expect(agreed.refundDueAt).toBeTruthy();
      const phases = [
        ['AGREED', 'Согласован. Ожидается отправка денег.', 'Согласовано'],
        ['REFUND_SENT', 'Деньги отправлены — ожидается подтверждение клиники', 'Возврат денег отправлен'],
        ['REFUND_RECEIVED', 'Клиника подтвердила получение денег', 'Возврат денег получен'],
      ] as const;
      let proofId: string | null = null;
      let sentAt: string | null = null;
      for (const [index, [status, label, operatorLabel]] of phases.entries()) {
        const before = await workflow();
        expect(before.version).toBe(approved.result.version + index);
        expect(before.returns).toMatchObject([{
          id: agreed.id, kind: 'PARTIAL_CANCELLATION', status, amountMinor: '150000', currency: 'KZT',
          refundDueAt: agreed.refundDueAt, refundDocumentId: proofId,
          refundSentAt: sentAt, refundReceivedAt: index === 2 ? expect.any(String) : null,
        }]);
        // A stale version alone is not evidence of the refund guard. Retry on the live version too.
        expect((await api(supplier, route, correction, 409)).message).toContain('Заказ изменился');
        const fresh = { ...correction, expectedVersion: before.version, idempotencyKey: randomUUID() };
        for (const attempt of [fresh, fresh, { ...fresh, idempotencyKey: randomUUID() }]) {
          expect((await api(supplier, route, attempt, 409)).message).toContain('без пересечения с возвратом');
        }
        expect(await send(supplier, approved.input)).toEqual(approved.result);
        for (const actor of [buyer,supplier]) {
          const current = await workflow(actor);
          expect(current).toMatchObject({
            version: before.version, paymentStatus: 'PAID', corrections: [], correctionPending: false,
            order: { subtotalAmountMinor: '300000', items: [{ acceptedQuantity: '2' }] },
            paymentSummary: { confirmedAmountMinor: invoiceMinor, remainingAmountMinor: '0', overpaidAmountMinor: '0' },
          });
          expect(current.returns).toEqual(before.returns);
        }
        const claim = await db.orderTransferClaim.findUniqueOrThrow({ where: { id: correction.claimId } });
        expect(claim.receivedAmountMinor?.toString()).toBe(invoiceMinor);
        expect(claim.correctedAmountMinor).toBeNull();
        expect(await db.transferCorrection.count({ where })).toBe(0);
        expect(await db.orderManualReturn.count({ where })).toBe(1);
        expect(await db.orderWorkflowEvent.count({ where: { ...where, action: 'REQUEST_CORRECTION' } })).toBe(0);
        expect(await db.orderWorkflowEvent.count({ where: { ...where, action: 'SEND_MANUAL_REFUND' } })).toBe(index ? 1 : 0);
        expect(await db.orderWorkflowEvent.count({ where: { ...where, action: 'RECEIVE_MANUAL_REFUND' } })).toBe(index === 2 ? 1 : 0);
        expect(await db.document.count({ where: { ...where, kind: 'PAYMENT_PROOF' } })).toBe(index ? 1 : 0);
        expect(await stock()).toEqual(['98','98','0']);
        const consumed = await db.inventoryReservation.findUniqueOrThrow({ where: { supplierOrderItemId: paid.order.items[0].id } });
        expect(consumed.status).toBe('CONSUMED');
        expect(consumed.quantity.toString()).toBe('2');
        expect((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe('CANCELLED');
        console.log(order.orderNumber, status, 'transfer 4500, refund 1500, order 3000, stock 98, correction blocked');

        for (const p of [page,seller,admin]) {
          await open(p);
          if (p === seller) {
            await expect(p.getByText(/Исправление перевода недоступно из-за заявки/)).toBeVisible();
            await expect(button(p,'Сообщить об ошибке в оплате')).toHaveCount(0);
          }
          if (p !== admin) {
            const summary = p.locator('dl').filter({ hasText: 'Поставщик подтвердил получение' });
            await expect(summary).toContainText(/Сумма заказа\s*3\s*000/);
            await expect(summary).toContainText(/Поставщик подтвердил получение\s*4\s*500/);
            await expect(summary).toContainText(/Осталось оплатить\s*0,00/);
            await expect(summary).toContainText(/Переплата к возврату\s*0,00/);
            if (status === 'REFUND_RECEIVED') {
              await expect(summary).toContainText(/Клиника подтвердила получение возвратов\s*1\s*500/);
            } else {
              await expect(summary).not.toContainText('Клиника подтвердила получение возвратов');
            }
            await returnsTab(p);
          }
          const card = p.getByText(cancellation.reason, { exact: true }).locator('..');
          await expect(card).toBeVisible();
          await expect(card).toContainText(p === admin ? operatorLabel : label);
          await expect(card.getByRole('heading')).toContainText(/1\s*500/);
          await expect(button(p,'Одобрить исправление')).toHaveCount(0);
          if (p === admin) {
            await expect(p.getByText(/Подтверждённое поступление:\s*4\s*500/)).toBeVisible();
          } else {
            const download = button(card, 'Скачать квитанцию возврата');
            await expect(download).toHaveCount(index ? 1 : 0);
            if (index === 2) {
              const [file] = await Promise.all([p.waitForEvent('download'), download.click()]);
              expect((await readFile(await file.path())).equals(receipt)).toBe(true);
            }
          }
          expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          await card.screenshot({path:info.outputPath(status + '-' + (p === page ? 'clinic' : p === seller ? 'supplier' : 'operator') + '.png')});
        }
        if (status === 'AGREED') {
          await seller.getByLabel('Квитанция возврата, PDF до 10 МБ').setInputFiles({ name: 'refund.pdf', mimeType: 'application/pdf', buffer: receipt });
          const sent = await submitRefund(seller, 'Приложить квитанцию отправленного возврата', 'SEND_MANUAL_REFUND');
          proofId = sent.input.documentId;
          sentAt = (await workflow()).returns[0].refundSentAt;
          expect(proofId).toBeTruthy();
          expect(sentAt).toBeTruthy();
        } else if (status === 'REFUND_SENT') {
          await expect(button(page, 'Подтвердить получение возврата')).toBeDisabled();
          await page.getByRole('checkbox', { name: 'Деньги в указанной сумме поступили на счёт клиники' }).press('Space');
          await submitRefund(page, 'Подтвердить получение возврата', 'RECEIVE_MANUAL_REFUND');
        } else {
          await expect(button(page,'Подтвердить получение возврата')).toHaveCount(0);
          await expect(button(seller,'Приложить квитанцию отправленного возврата')).toHaveCount(0);
        }
      }
      await admin.close();
      return;
    }

    const startConflict = async () => {
      const proof = await api(supplier, '/documents/upload', {
        ownerOrganizationId: supplier.organizationId, supplierOrderId: order.id, kind: 'OTHER', format: 'PDF',
        title: 'Основание для проверки перевода', documentNumber: randomUUID(), requiredSignatureCount: 0,
        fileName: 'proof.pdf', contentBase64: proofBuffer.toString('base64'),
      });
      const correction = {
        action: 'REQUEST_CORRECTION', claimId: original.claims[0].id, actualMinor: '0', proofId: proof.id,
        reason: 'Уточнение по выписке', expectedVersion: original.version, idempotencyKey: randomUUID(),
      };
      // Both requests refer to the same snapshot. Exercise each serialization and the actual race.
      const correct = () => request.post('/api'+route,{headers:{authorization:'Bearer '+supplier.accessToken},data:correction});
      const cancel = () => request.post('/api'+path+'/workflow',{headers:{authorization:'Bearer '+buyer.accessToken},data:cancellation});
      const responses = conflict === 'concurrent' ? await Promise.all([correct(),cancel()])
        : conflict === 'correction first' ? [await correct(),await cancel()] : [await cancel(),await correct()];
      const [correctionResponse, cancelResponse] = conflict === 'cancellation first' ? responses.reverse() : responses;
      const statuses = [correctionResponse.status(),cancelResponse.status()];
      if (conflict === 'concurrent') expect([...statuses].sort()).toEqual([201,409]);
      else expect(statuses).toEqual(conflict === 'correction first' ? [201,409] : [409,201]);
      const held = await workflow();
      expect(held.version).toBe(original.version+1);
      expect(held.paymentSummary).toEqual(original.paymentSummary);
      expect(held.corrections.length + held.returns.length).toBe(1);
      expect(await stock()).toEqual(['97','97','0']);
      await dispatchBlocked();
      console.log(order.orderNumber, conflict, 'correction',correctionResponse.status(),'cancellation',cancelResponse.status());
      if (correctionResponse.ok()) {
        expect(held.returns).toHaveLength(0);
        return {input:correction,result:await correctionResponse.json()};
      }

      expect(held.returns).toMatchObject([{status:'REQUESTED',amountMinor:'150000',refundDueAt:null}]);
      expect(await send(buyer,cancellation)).toEqual(await cancelResponse.json());
      await api(supplier,route,{...correction,expectedVersion:held.version,idempotencyKey:randomUUID()},409);
      expect(await db.transferCorrection.count({where:{supplierOrderId:order.id}})).toBe(0);
      for (const p of [page,seller,admin]) {
        await open(p);
        if (p===seller) {
          await expect(p.getByText(/Исправление перевода недоступно из-за заявки/)).toBeVisible();
          await expect(button(p,'Сообщить об ошибке в оплате')).toHaveCount(0);
        }
        if (p!==admin) await returnsTab(p);
        await expect(p.getByText(cancellation.reason,{exact:true})).toBeVisible();
      }
      // The request is still pending, so a supplier who found no money rejects the refund.
      await seller.getByLabel('Комментарий к решению о возврате').fill('Поступления нет, нужна сверка перевода');
      const rejection = await submit(seller,path+'/workflow',button(seller,'Отклонить заявку'),'DECIDE_RETURN');
      expect(await send(supplier,rejection.input)).toEqual(rejection.result);
      expect((await workflow()).returns).toMatchObject([{status:'REJECTED',refundDueAt:null}]);
      expect(await stock()).toEqual(['97','97','0']);
      await open(seller);
      await expect(button(seller,'Сообщить об ошибке в оплате')).toBeVisible();
      const input = {...correction, expectedVersion:rejection.result.version, idempotencyKey:randomUUID()};
      return {input,result:await api(supplier,route,input)};
    };

    const requested = conflict ? await startConflict() : await requestInCabinet();
    expect(await api(supplier,route,requested.input)).toEqual(requested.result);
    await api(supplier,route,{...requested.input,reason:'Изменение повтора'},409);
    await api(buyer,route,requested.input,403);
    await send(buyer, await command('REPORT_TRANSFER',{invoiceDocumentId:invoice.id,amountMinor:invoiceMinor,paidAt:new Date().toISOString()}),409);
    if (!handed && !actual) {
      await grant(operator,['payment.transfer.confirm','document.upload']);
      await api(operator,route,requested.input,404);
      await api(supplier,route,{ ...requested.input,idempotencyKey:randomUUID() },409);
    }
    if(!handed) await dispatchBlocked();
    const current=await workflow();
    expect(current.corrections).toHaveLength(1);
    if (conflict) {
      expect(current.canRequestPartialCancellation).toBe(false);
      expect(current.paymentSummary.confirmedAmountMinor).toBe(invoiceMinor);
      await send(buyer,{...cancellation,expectedVersion:current.version,idempotencyKey:randomUUID()},409);
      await open(seller);
      await page.setViewportSize({width:390,height:880});
      for (const p of [page,admin]) {
        await open(p);
        await expect(panel(p)).toContainText('Ожидает подписи поставщика');
        await expect(panel(p)).toContainText(/4\s*500/);
      }
      for (const p of [page,seller]) {
        await returnsTab(p);
        await expect(p.getByText(/Отмена и возврат приостановлены/)).toBeVisible();
        await expect(p.getByLabel('Причина обращения')).toHaveCount(0);
        await expect(p.getByRole('button',{name:/Запросить частичную отмену|Отправить заявку на возврат/})).toHaveCount(0);
      }
      await seller.getByRole('tab',{name:'Оплата',exact:true}).press('Enter');
    }
    const record=current.corrections[0];
    const decision=await command('REVIEW_CORRECTION',{approve:true,reason:'Без подписи',correctionId:record.id});
    await api(operator,route,decision,409);
    await api(supplier,route,await command('SIGN_CORRECTION',{correctionId:record.id,checksum:'0'.repeat(64),testOnly:true}),409);
    await submit(seller,route,button(seller,'Подписать тестовой подписью'));
    await open(admin);
    await expect(panel(admin)).toContainText('На проверке у оператора');
    await reason(admin).fill('Сверено с выпиской поставщика');
    if (!conflict && !handed && !actual) {
      const action=await command('REVIEW_CORRECTION',{approve:true,reason:'Проверка отката',correctionId:record.id});
      const signPermission=await db.permission.findUniqueOrThrow({where:{code:'document.sign'}});
      const signer=await db.role.findFirstOrThrow({ where:{organizationId:supplier.organizationId}});
      await db.rolePermission.deleteMany({where:{roleId:signer.id,permissionId:signPermission.id}});
      await api(operator,route,action,403);
      await grant(supplier,['document.sign']);
      const trigger='p12_rollback_'+randomUUID().replaceAll('-','');
      await db.$executeRawUnsafe(`CREATE FUNCTION "${trigger}"() RETURNS trigger AS $$ BEGIN IF NEW."aggregateId" = '${order.id}' AND NEW."payload"->>'action' = 'REVIEW_CORRECTION' THEN RAISE EXCEPTION 'synthetic correction rollback'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
      await db.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION "${trigger}"()`);
      try {
        await api(operator,route,action,500);
        expect((await workflow()).corrections[0].status).toBe('REVIEW');
        expect(await stock()).toEqual(['90','90','0']);
        expect((await workflow()).paymentStatus).toBe('PAID');
      } finally {
        await db.$executeRawUnsafe(`DROP TRIGGER "${trigger}" ON "OutboxEvent"`);
        await db.$executeRawUnsafe(`DROP FUNCTION "${trigger}"()`);
      }
    }
    if (conflict) {
      await dispatchBlocked();
      expect(await stock()).toEqual(['97','97','0']);
    }
    const approved=await submit(admin,route,button(admin,'Одобрить исправление'));
    let last=approved,actor=operator;
    if(handed){
      expect((await workflow()).paymentStatus).toBe('PAID');
      await open(page);
      await expect(panel(page)).toContainText('Нужен ответ клиники');
      await reason(page).fill(dispute?'Прошу проверить расхождение':'Подтверждаю сумму');
      last=await submit(page,route,button(page,dispute?'Оспорить исправление':'Согласиться с исправлением'));
      actor=buyer;
      if(dispute){
        expect((await workflow()).paymentStatus).toBe('PAID');
        await open(admin);
        await expect(panel(admin)).toContainText('Открыт спор по оплате');
        await reason(admin).fill('Обе выписки подтверждают исправление');
        last=await submit(admin,route,button(admin,'Разрешить спор и исправить'));
        actor=operator;
      }
    }
    expect(await api(actor,route,last.input)).toEqual(last.result);
    const result=await workflow();
    const debt=BigInt(handed)*unitMinor>BigInt(actual)*100n?BigInt(handed)*unitMinor-BigInt(actual)*100n:0n;
    expect(result).toMatchObject({status:handed?original.status:'AWAITING_PAYMENT',paymentStatus:'UNPAID',correctionPending:false,
      paymentSummary:{confirmedAmountMinor:String(BigInt(actual)*100n)},returns:conflict ? current.returns : [],corrections:[{status:'APPLIED',debtMinor:String(debt),
      unshippedMinor:String(BigInt(invoiceMinor)-BigInt(actual)*100n-debt)}]});
    expect(result.manualInvoiceReservation.dueAt).toEqual(original.manualInvoiceReservation.dueAt);
    expect(result.manualInvoiceReservation.reviewUntil).toEqual(original.manualInvoiceReservation.reviewUntil);
    expect(await stock()).toEqual([String(100-handed),expired ? String(100-handed) : available,expired ? '0' : String(units-handed)]);
    if (conflict) {
      const where = {supplierOrderId:order.id};
      expect(result.order.items[0].acceptedQuantity).toBe('3');
      expect(result.paymentSummary).toMatchObject({remainingAmountMinor:'450000',overpaidAmountMinor:'0'});
      const reservation = await db.inventoryReservation.findUniqueOrThrow({where:{supplierOrderItemId:paid.order.items[0].id}});
      expect(reservation.status).toBe('ACTIVE');
      expect(reservation.quantity.toString()).toBe('3');
      expect((await db.shipment.findUniqueOrThrow({where:{id:shipment.id}})).status).toBe('CANCELLED');
      expect(await db.orderManualReturn.count({where:{...where,status:{not:'REJECTED'}}})).toBe(0);
      expect(await db.orderWorkflowEvent.count({where:{...where,action:{in:['SEND_MANUAL_REFUND','RECEIVE_MANUAL_REFUND']}}})).toBe(0);
      expect(await db.shipment.count({where:{...where,dispatchedAt:{not:null}}})).toBe(0);
      await send(buyer,{...cancellation,expectedVersion:result.version,idempotencyKey:randomUUID()},409);
      expect((await workflow(supplier)).paymentSummary).toEqual(result.paymentSummary);
      expect(await stock()).toEqual(['100','97','3']);
    }
    if (expired && handed) {
      await send(supplier,await command('DECLARE_LATE_REFUND',{reason:'Недопустимый возврат за выданное'}),409);
    }
    const claim=await db.orderTransferClaim.findUniqueOrThrow({where:{id:record.claimId}});
    expect(claim.receivedAmountMinor?.toString()).toBe(invoiceMinor);
    expect(claim.correctedAmountMinor?.toString()).toBe(String(BigInt(actual)*100n));
    expect(await db.supportTicket.count({ where: {id:record.ticketId,status:'RESOLVED'} })).toBe(1);
    expect(await db.orderWorkflowEvent.count({where:{supplierOrderId:order.id,action:last.input.action}})).toBe(1);
    expect(await db.outboxEvent.count({where:{aggregateId:order.id,payload:{path:['eventId'],equals:last.result.eventId}}})).toBe(1);
    expect(await db.transferCorrection.count({where:{supplierOrderId:order.id}})).toBe(1);
    await page.setViewportSize({width:390,height:880});
    for(const p of [page,seller,admin]){
      await open(p,true);
      await expect(panel(p)).toContainText('Оплата исправлена');
      await expect(panel(p)).toContainText('Тестовая подпись поставщика');
      expect(await panel(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
      if (conflict) {
        await expect(panel(p)).toContainText(/за оставшиеся товары — 4\s*500/);
        await panel(p).screenshot({path:info.outputPath(p===page?'clinic.png':p===seller?'supplier.png':'operator.png')});
      }
      if (!handed && !actual && p !== admin) {
        await expect(p.getByText('Перевод 1 · Исправлено, поступления нет')).toBeVisible();
      }
      if (handed===6 && !actual) {
        const [download] = await Promise.all([
          p.waitForEvent('download'),
          button(panel(p),'Основание поставщика (PDF)').click(),
        ]);
        expect((await readFile(await download.path())).equals(proofBuffer)).toBe(true);
        await expect(panel(p)).toContainText(/60\s*000/);
        await expect(panel(p)).toContainText(/40\s*000/);
      }
      if(handed===6)await panel(p).screenshot({path:info.outputPath(p===page?'clinic.png':p===seller?'supplier.png':'operator.png')});
    }
    if (handed === 10 || (handed === 6 && !actual)) {
      await send(buyer,await command('REPORT_TRANSFER',{invoiceDocumentId:invoice.id,amountMinor:'10000000',paidAt:new Date().toISOString()}));
      const pending = (await workflow()).claims.find((c:{status:string})=>c.status==='PENDING');
      await send(supplier,await command('CONFIRM_TRANSFER',{claimId:pending.id}));
      expect((await workflow()).paymentStatus).toBe('PAID');
      expect(await stock()).toEqual(['90','90','0']);
    }
    if (handed===6 && actual===80000) {
      const propose = async (qty: string, status=201) => send(supplier,await command('PROPOSE_PAID_PART',{items:[{itemId:paid.order.items[0].id,quantity:qty}]}),status);
      await propose('3',409);
      await propose('2');
      const part=(await workflow()).paidParts.find((p:{status:string})=>p.status==='PENDING');
      await send(buyer,await command('DECIDE_PAID_PART',{partId:part.id,accepted:true}));
      expect(await stock()).toEqual(['92','90','2']);
      await propose('1',409);
    }
    if(!handed && actual===60000) {
      await send(supplier,await command('PROPOSE_PAID_PART',{items:[{itemId:paid.order.items[0].id,quantity:'7'}]}),409);
      await send(supplier,await command('PROPOSE_PAID_PART',{items:[{itemId:paid.order.items[0].id,quantity:'6'}]}));
      const part=(await workflow()).paidParts.find((p:{status:string})=>p.status==='PENDING');
      await send(buyer,await command('DECIDE_PAID_PART',{partId:part.id,accepted:true}));
      expect(await stock()).toEqual(['94','90','4']);
      const nextShip=await api(supplier,path+'/shipments',makeShipment(6));
      let version=nextShip.version;
      const transitions='/shipments/'+nextShip.id+'/transitions';
      for(const status of ['PLANNED','PACKING','READY'])version=(await api(supplier,transitions,{status,version})).version;
      const create=await command('REQUEST_CORRECTION',{claimId:record.claimId,proofId:record.proofId,actualMinor:'0',reason:'Параллельная проверка'});
      const race=await Promise.all([[route,create],[transitions,{status:'DISPATCHED',version}]].map(([url,data])=>
        request.post('/api'+url,{headers:{authorization:'Bearer '+supplier.accessToken},data})));
      expect(race.map(r=>r.status()).sort()).toEqual([201,409]);
      if(race[0].status()===201){
        const opened=(await workflow()).corrections.at(-1);
        await api(operator,route,await command('REVIEW_CORRECTION',{correctionId:opened.id,approve:false,reason:'Не подтверждается'}));
        expect((await workflow()).corrections.at(-1).status).toBe('REJECTED');
      }
      expect(await stock()).toEqual(['94','90','4']);
    }
    await admin.close();
    console.log(order.orderNumber, 'handed',handed,'actual',actual,'debtMinor',debt,'stock',await stock());
  } finally {
    await seller.close();
    const orders = await db.supplierOrder.findMany({ where: scopedOrders, select: { id: true } });
    const ids = orders.map(order => order.id);
    const shipments = await db.shipment.findMany({ where: { supplierOrderId: { in: ids } }, select: { id: true } });
    const shipmentIds = shipments.map(shipment => shipment.id);
    const documents = await db.document.findMany({ where: { supplierOrderId: { in: ids }, ownerOrganizationId: { in: orgs } }, select: { id: true } });
    await db.orderPaidPart.deleteMany({where:{supplierOrderId:{in:ids}}});
    await db.transferCorrection.deleteMany({where:{supplierOrderId:{in:ids}}});
    const tickets = await db.supportTicket.findMany({where:{organizationId:{in:orgs}},select:{id:true}});
    const ticketIds=tickets.map(t=>t.id);
    await db.supportLink.deleteMany({where:{ticketId:{in:ticketIds}}});
    await db.outboxEvent.deleteMany({where:{aggregateId:{in:ticketIds}}});
    await db.supportTicket.deleteMany({where:{id:{in:ticketIds}}});
    await db.orderManualReturn.deleteMany({ where: { supplierOrderId: { in: ids } } });
    await db.orderPaymentReduction.deleteMany({ where: { supplierOrderId: { in: ids } } });
    await db.orderTransferClaim.deleteMany({ where: { supplierOrderId: { in: ids } } });
    await db.notification.deleteMany({ where: { recipientOrganizationId: { in: orgs } } });
    await db.documentParticipant.deleteMany({ where: { documentId: { in: documents.map(document => document.id) } } });
    await db.document.deleteMany({ where: { id: { in: documents.map(document => document.id) } } });
    await db.uploadAsset.deleteMany({ where: { organizationId: { in: orgs } } });
    await db.fulfillmentStep.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
    await db.shipmentItem.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
    await db.orderDiscrepancyEvent.deleteMany({ where: { supplierOrderId: { in: ids } } });
    await db.orderDiscrepancy.deleteMany({ where: { supplierOrderId: { in: ids } } });
    await db.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
    await db.outboxEvent.deleteMany({ where: { aggregateId: { in: [...documents.map(document => document.id), ...shipmentIds] } } });
    await db.organizationRequisitesRevision.deleteMany({ where: { organizationId: { in: orgs } } });
    await db.organizationRequisites.deleteMany({ where: { organizationId: { in: orgs } } });
    await fixture.dispose();
  }
});
