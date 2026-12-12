import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { transferCorrectionCommandSchema } from "./transfer-corrections";
const claim = { action:"REQUEST_CORRECTION", expectedVersion:1, idempotencyKey: randomUUID(), proofId: randomUUID(),
  claimId: randomUUID(), actualMinor:"0", reason:"Не было поступления" };
it("requires a specific claim, evidence and exact amounts without approver input",()=>{
  expect(transferCorrectionCommandSchema.parse(claim)).toEqual(claim);
  for (const change of [{actualMinor:"1.2"},{actualMinor:"-1"},{actualMinor:1},{actualMinor:"1".repeat(21)},{proofId:null},
    {expectedVersion:0},{approve:true},{organizationId:randomUUID()},{reason:" "}]){
    expect(transferCorrectionCommandSchema.safeParse({...claim,...change}).success).toBe(false);
  }
});
it("requires a version and a reason for a disputed correction",()=>{
  const decision = {action:"RESOLVE_CORRECTION",approve:true,correctionId:randomUUID(),expectedVersion:3,idempotencyKey:randomUUID()};
  expect(transferCorrectionCommandSchema.safeParse(decision).success).toBe(false);
  expect(transferCorrectionCommandSchema.safeParse({...decision,reason:"Основание сверено"}).success).toBe(true);
});
