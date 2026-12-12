"use client";

import { useRef, useState } from "react";
import { unagreedClosedReturnStatuses, type OrderWorkflowResponse, type TransferCorrection, type TransferCorrectionCommand, type UploadDocumentInput } from "@marketplace/schemas";
import { DmButton, DmFileInput } from "./actions";
import { DmInput, DmField } from "./controls";
import { DmFeedback } from "./primitives";
import { formatMoney, parseMoneyInput } from "./money";
import { documentUploadFileError } from "./document-upload-model";
import { usePermissions } from "./permissions";

type Props = {
  data: OrderWorkflowResponse;
  party: "operator" | "buyer" | "supplier";
  correct: (orderId: string, command: TransferCorrectionCommand) => Promise<unknown>;
  upload?: (input: UploadDocumentInput) => Promise<{ id:string }>;
  refresh: () => Promise<void>;
  download: (id:string) => Promise<void>;
};
const titles: Record<TransferCorrection["status"], string> = {
  SIGNATURE: "Ожидает подписи поставщика", REVIEW: "На проверке у оператора",
  CLINIC: "Нужен ответ клиники", DISPUTED: "Открыт спор по оплате",
  REJECTED: "Исправление отклонено", APPLIED: "Оплата исправлена",
};

export function TransferCorrections(props: Props) {
  const { data, party } = props;
  const has = usePermissions();
  const canRequest = party === "supplier" && has("order.confirm","payment.transfer.confirm","document.upload") && !data.correctionPending;
  if (data.paymentChannel === "CARD") return null;
  const claims = canRequest ? data.claims.filter(claim =>
    claim.status === "CONFIRMED" && claim.invoiceDocumentId === data.invoiceDocumentId) : [];
  const blockedByReturn = data.returns?.some(value => !unagreedClosedReturnStatuses.includes(value.status));
  return <>
    {data.corrections?.map((record, index, all) =>
      <Correction key={record.id + record.status} {...props} record={record} latest={index === all.length-1} />)}
    {claims.length > 0 && blockedByReturn
      ? <p role="status">Исправление перевода недоступно из-за заявки на возврат. Проверьте её статус во вкладке «Возвраты».</p>
      : claims.map(claim => <Correction key={claim.id + data.version} {...props} claim={claim}/>)}
  </>;
}

function Correction({data, party, correct, refresh, upload, download, record, claim, latest}: Props & {
  record?: TransferCorrection; claim?: OrderWorkflowResponse["claims"][number]; latest?: boolean;
}) {
  const has = usePermissions();
  const [expanded, expand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File>();
  const cached = useRef<{ file:File; number:string; id?: string } | null>(null);
  const last = useRef<TransferCorrectionCommand | null>(null);
  const own = party === "supplier" ? data.order.supplierOrganizationId : data.order.buyerOrganizationId;
  const reviewing = party === "operator" && has("order.confirm","payment.reconcile","document.view") &&
    (record?.status === "REVIEW" || record?.status === "DISPUTED" || record?.status === "SIGNATURE");
  const responding = party === "buyer" && has("order.approve") && record?.status === "CLINIC";
  const signing = party === "supplier" && has("order.confirm","payment.transfer.confirm","document.sign") && record?.status === "SIGNATURE";
  const actual = /^0+([.,]0{1,2})?$/.test(amount.trim()) ? "0" : parseMoneyInput(amount);
  const invalid = busy || reason.trim().length < 3;
  const money = (n: string) => formatMoney(n, data.order.currency);
  const old = claim?.receivedAmountMinor ?? claim?.amountMinor;
  const send = async (command: TransferCorrectionCommand) => {
    last.current = command;
    await correct(data.orderId,command);
    last.current = null;
    await refresh();
  };
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await operation(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось выполнить действие. Обновите заказ."); }
    finally { setBusy(false); }
  };
  const attach = async () => {
    if (!file || !upload) throw new Error("Выберите PDF");
    if (cached.current?.file !== file) cached.current = {file,number:"P12-"+crypto.randomUUID()};
    if (cached.current.id) return cached.current.id;
    const contentBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]!);
      reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
      reader.readAsDataURL(file);
    });
    const result = await upload({ ownerOrganizationId: own, supplierOrderId: data.orderId, kind: "OTHER",
      format:"PDF", title:"Основание для проверки перевода", documentNumber:cached.current.number,
      fileName:file.name,contentBase64,requiredSignatureCount:0 });
    cached.current.id = result.id;
    return result.id;
  };
  const submit = (approve:boolean) => void run(async () => {
    const base = { expectedVersion: data.version, idempotencyKey:crypto.randomUUID() };
    if (claim && actual) return send({ ...base, action:"REQUEST_CORRECTION", claimId:claim.id, reason, actualMinor:actual, proofId:await attach() });
    if (!record) return;
    const step = { ...base, correctionId:record.id };
    if (signing) {
      const command = { ...step, action:"SIGN_CORRECTION" as const, checksum:record.checksum };
      if (data.correctionTestMode) return send({ ...command,testOnly:true });
      const { NcalayerClient } = await import("@marketplace/eds-client");
      const signed = await new NcalayerClient({locale:"ru",timeoutMs:120000}).signCmsDetached(new TextEncoder().encode(record.statement));
      return send({...command, signedContainerBase64:signed.signedContainerBase64});
    }
    if (responding) return send({...step,action:"RESPOND_CORRECTION",agree:approve,reason,...(file ? {proofId:await attach()}:{})});
    if (reviewing) return send({...step,action:record.status==="DISPUTED"?"RESOLVE_CORRECTION":"REVIEW_CORRECTION",approve,reason});
  });
  if (claim && !expanded) return <DmButton appearance="subtle" onClick={()=>expand(true)}>
    Сообщить об ошибке в оплате{data.claims.length>1 ? " №"+(data.claims.indexOf(claim)+1)+" ("+money(old!)+")":""}
  </DmButton>;
  return <section aria-label="Исправление перевода" className="dm-order-card">
    <h3>{record ? titles[record.status] : "Ошибка в оплате"}</h3>
    {record ? <>
      <p>Подтверждено ранее {money(record.previousMinor)}. По данным поставщика {money(record.actualMinor)}.</p>
      <p style={{overflowWrap:"anywhere"}}>{record.reason}</p>
      {record.testSignature ? <p>Тестовая подпись поставщика</p>:null}
      {[record.reviewerReason, record.clinicReason, record.resolution].map((text,i)=>text ?
        <p key={i} style={{overflowWrap:"anywhere"}}>{["Проверка Market","Ответ клиники","Решение по спору"][i]} — {text}</p> : null)}
      {record.status !== "REJECTED" ? <p>{record.status === "APPLIED" ? "На момент исправления" : "После исправления"} долг за переданное — {money(record.debtMinor)}, за оставшиеся товары — {money(record.unshippedMinor)}.</p>:null}
      {latest && data.correctionPending ? <p role="status">Повторно платить не нужно. Новая выдача приостановлена до решения.</p> : null}
      {has("document.view") ? <div className="dm-order-actions">
        <DmButton disabled={busy} onClick={()=>void run(()=>download(record.proofId))}>Основание поставщика (PDF)</DmButton>
        {record.clinicProofId ? <DmButton disabled={busy} onClick={()=>void run(()=>download(record.clinicProofId!))}>Документ клиники (PDF)</DmButton>:null}
      </div>:null}
    </>:null}
    {claim ? <>
      <p>Подтверждено {money(old!)}. Если денег не было, укажите 0.</p>
      <DmField label="Фактически получено, ₸" validationState={amount && (!actual || actual===old)?"error":"none"}
        validationMessage={amount && (!actual || actual===old)?"Введите новую сумму с точностью до двух знаков":undefined}>
        <DmInput inputMode="decimal" value={amount} disabled={busy} onChange={(_,d)=>setAmount(d.value)} />
      </DmField>
    </>:null}
    {claim || responding || reviewing ? <DmField label="Основание решения" hint="От 3 символов">
      <DmInput value={reason} disabled={busy} maxLength={1000} onChange={(_,d)=>setReason(d.value)}/>
    </DmField>:null}
    {claim || (responding && has("document.upload")) ? <label>
      {claim ? "Подтверждающий PDF" : "Документ клиники (необязательно)"}.
      Приложите только сведения об этом переводе. Файл увидят обе стороны и оператор.
      <DmFileInput accept=".pdf,application/pdf" disabled={busy} style={{maxWidth:"100%"}} onChange={e=>{
        const candidate=e.target.files?.[0];
        const issue=candidate && (!/\.pdf$/i.test(candidate.name) ? "Приложите документ в формате PDF." : documentUploadFileError(candidate));
        setError(issue || ""); setFile(issue ? undefined : candidate);
      }}/>
    </label>:null}
    <div className="dm-order-actions">
      {claim ? <><DmButton disabled={invalid || !file || !actual || old===actual} onClick={()=>submit(true)}>Отправить на подпись</DmButton>
        <DmButton disabled={busy} onClick={()=>expand(false)}>Отмена</DmButton></>:null}
      {signing ? <DmButton disabled={busy} onClick={()=>submit(true)}>{data.correctionTestMode ? "Подписать тестовой подписью":"Подписать исправление через NCALayer"}</DmButton>:null}
      {responding ? <><DmButton disabled={invalid} onClick={()=>submit(true)}>Согласиться с исправлением</DmButton>
        <DmButton disabled={invalid} onClick={()=>submit(false)}>Оспорить исправление</DmButton></>:null}
      {reviewing ? <>{record.status!=="SIGNATURE" ? <DmButton disabled={invalid} onClick={()=>submit(true)}>{record.status==="DISPUTED"?"Разрешить спор и исправить":"Одобрить исправление"}</DmButton>:null}
        <DmButton disabled={invalid} onClick={()=>submit(false)}>Отклонить исправление</DmButton></>:null}
    </div>
    {busy ? <p role="status">Выполняем действие…</p>:null}
    {error ? <><DmFeedback tone="danger" title="Не удалось завершить действие" description={error}/>
      <DmButton onClick={()=>void refresh()}>Обновить заказ</DmButton>
      {last.current ? <DmButton onClick={()=>void run(()=>send(last.current!))}>Повторить последний запрос</DmButton>:null}</>:null}
  </section>;
}
