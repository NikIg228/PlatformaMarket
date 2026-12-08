import { connection } from "next/server";
import { Manrope } from "next/font/google";
import "@marketplace/ui/styles.css";
import type { ReactNode } from "react";
import { MarketplaceProviders } from "./marketplace-providers";
const font = Manrope({ subsets: ["cyrillic", "latin"], variable: "--font-sans" });
export const metadata = { title: "PlatformaMarket", description: "Закупки для клиник и поставщиков" };
export default async function Layout({ children }: { children: ReactNode }) {
  await connection();
  return <html lang="ru" className={font.variable}><body><MarketplaceProviders>{children}</MarketplaceProviders></body></html>;
}
