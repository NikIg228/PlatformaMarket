import { SupplierLegalScreen } from "../../../../../supplier-web/app/legal/[code]/code-screen";

export default function Page({ params }: { params: Promise<{ code: string }> }) {
  return <SupplierLegalScreen params={params} embedded />;
}
