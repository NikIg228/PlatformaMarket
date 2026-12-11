import { workspaceLocale, workspaceText, withWorkspaceLocale, type WorkspaceLocale } from "./workspace-locale";

export function workspacePageTitle(pathname: string, locale: WorkspaceLocale = "ru") {
  const page = pathname.replace(/^\/(clinic|supplier)\/?/, "").replace(/\/$/, "");
  const titles: Record<string, string> = {
    cart: "Корзина", "cart/lists": "Списки закупок", products: "Товары", orders: "Заказы", documents: "Документы",
    settings: "Настройки организации", profile: "Мой профиль", notifications: "Уведомления", messages: "Сообщения", support: "Поддержка",
    "products/proposals": "Заявки на новые товары", "products/corrections": "Исправления карточек",
    "products/new": "Добавить товар", "products/import": "Загрузить из файла",
    "products/inventory": "Остатки", "products/promotions": "Акции поставщика", "settings/sources": "Источники товаров",
  };
  if (page === "analytics") return workspaceText(locale, pathname.startsWith("/clinic") ? "Аналитика закупок" : "Аналитика продаж");
  if (page.startsWith("orders/")) return workspaceText(locale, "Заказ");
  if (page.startsWith("purchase/")) return workspaceText(locale, "Заказ");
  return workspaceText(locale, titles[page] ?? "Главная");
}

/** Product navigation follows the section hierarchy, never the browser's previous origin. */
export function workspaceNavigation(pathname: string, search = "") {
  const locale = workspaceLocale(new URLSearchParams(search).get("lang"));
  return navigationItems(pathname, search).map(item => ({
    title: workspaceText(locale, item.title), href: withWorkspaceLocale(item.href, locale),
  }));
}

function navigationItems(pathname: string, search: string) {
  const title = workspacePageTitle(pathname);
  if (pathname === "/clinic/cart/lists") return [{ title: "Корзина", href: "/clinic/cart" }, { title, href: pathname }];
  if (!pathname.startsWith("/supplier/products/")) return [{ title, href: pathname }];
  const query = new URLSearchParams(search);
  const items = [{ title: "Товары", href: "/supplier/products" }];
  if (pathname === "/supplier/products/new" && query.get("request") === "1") {
    items.push({ title: "Заявки на новые товары", href: "/supplier/products/proposals" });
    items.push({ title: "Новая заявка", href: pathname + "?request=1" });
  } else {
    items.push({ title: title === "Акции поставщика" ? "Акции" : title, href: pathname });
    if (query.get("mode") === "new" && pathname.endsWith("/promotions")) items.push({ title: "Создать акцию", href: pathname + "?mode=new" });
    if (query.get("mode") === "new" && pathname.endsWith("/corrections")) items.push({ title: "Предложить исправление", href: pathname + "?mode=new" });
  }
  return items;
}
