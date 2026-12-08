export function canSubmitPurchase(input:{status:string;hasCheckout:boolean;busy:boolean;changed:boolean;version:number;validatedVersion?:number;canCheckout?:boolean;requiresAcceptance?:boolean;pending:boolean}){
  if(input.busy||input.hasCheckout||!['DRAFT','ACTIVE'].includes(input.status))return false;
  if(input.pending)return true;
  return !input.changed&&input.validatedVersion===input.version&&input.canCheckout===true&&!input.requiresAcceptance;
}
