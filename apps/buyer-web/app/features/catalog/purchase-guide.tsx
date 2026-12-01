"use client";

import { useRef, useState } from "react";
import { DmButton } from "@marketplace/ui/actions";
import { DmDialog } from "@marketplace/ui/primitives";
import styles from "./compact-catalog.module.css";

const copy = {
  ru: {
    title: "Как купить",
    description: "Каталог открыт всем. Вот как оформить закупку от имени клиники.",
    close: "Понятно",
    steps: [
      ["Выберите предложение", "Откройте товар и сравните цены, упаковки, наличие и условия доставки у поставщиков."],
      ["Войдите и соберите корзину", "При покупке войдите в кабинет клиники или зарегистрируйте клинику. Добавьте выбранные позиции."],
      ["Оформите заказ", "Проверьте количество, выберите адрес и способ получения. Если поставщиков несколько, корзина разделится на отдельные заказы."],
      ["Дождитесь подтверждения и оплатите", "Поставщик подтвердит заказ или предложит изменения. Если условия изменились, сначала согласуйте их. До оплаты проверьте итоговые суммы товара и доставки."],
      ["Получите товар и документы", "Следите за статусом в заказе. После получения проверьте состав и количество. Документы доступны в кабинете клиники."],
    ],
  },
  kk: {
    title: "Қалай сатып алуға болады",
    description: "Каталог барлығына ашық. Төменде клиника атынан сатып алу қадамдары берілген.",
    close: "Түсінікті",
    steps: [
      ["Ұсынысты таңдаңыз", "Тауар бетін ашып, жеткізушілердің бағасын, қаптамасын, қордағы санын және жеткізу шарттарын салыстырыңыз."],
      ["Кіріп, тауарларды себетке қосыңыз", "Сатып алу үшін клиника кабинетіне кіріңіз немесе клиниканы тіркеңіз. Таңдалған тауарларды себетке қосыңыз."],
      ["Тапсырысты рәсімдеңіз", "Тауар санын тексеріп, мекенжай мен алу тәсілін таңдаңыз. Бірнеше жеткізуші болса, жеке тапсырыстар жасалады."],
      ["Растауды күтіп, төлеңіз", "Жеткізуші тапсырысты растайды немесе өзгерістер ұсынады. Шарттар өзгерсе, алдымен оларды келісіңіз. Төлемге дейін тауар мен жеткізудің түпкілікті құнын тексеріңіз."],
      ["Тауар мен құжаттарды алыңыз", "Тапсырыс күйін қадағалаңыз. Тауарды алған соң құрамы мен санын тексеріңіз. Құжаттар клиника кабинетінде қолжетімді."],
    ],
  },
} as const;

export function PurchaseGuide({ locale }: { locale: keyof typeof copy }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const text = copy[locale];

  return <>
    <DmButton ref={trigger} appearance="subtle" aria-haspopup="dialog" onClick={() => setOpen(true)}>{text.title}</DmButton>
    <DmDialog open={open} onOpenChange={setOpen} onClosed={() => trigger.current?.focus({ preventScroll: true })}
      title={text.title} description={text.description}
      actions={<DmButton appearance="primary" onClick={() => setOpen(false)}>{text.close}</DmButton>}>
      <ol className={styles.purchaseSteps}>
        {text.steps.map(([title, detail]) => <li key={title}><strong>{title}</strong><p>{detail}</p></li>)}
      </ol>
    </DmDialog>
  </>;
}
