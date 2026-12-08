import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { TransportPackage } from '@marketplace/schemas';

export function shippingParcels(lines: Array<{ quantity: string; package: TransportPackage }>) {
  const parcels: Array<{ weight: number; length: number; width: number; height: number }> = [];
  for (const line of lines) {
    if(line.package.enabled===false) throw new ConflictException('Поставщик отключил доставку перевозчиком для товара. Выберите другой способ доставки.');
    const quantity = new Prisma.Decimal(line.quantity);
    if (!quantity.isInteger() || !quantity.gt(0)) throw new ConflictException('Для расчёта доставки нужны целые единицы продажи. Уточните упаковку у поставщика.');
    const boxes=[line.package,...(line.package.alternatives??[])].sort((a,b)=>b.unitsPerPackage-a.unitsPerPackage);
    let remaining=quantity.toNumber();
    while(remaining>0){
      const box=boxes.find(value=>value.unitsPerPackage<=remaining)??boxes[boxes.length-1];
      if(parcels.length>=20)throw new ConflictException('Получилось больше 20 мест. Поставщик должен уточнить транспортную упаковку.');
      const {weight,length,width,height}=box;
      parcels.push({weight,length,width,height});
      remaining-=box.unitsPerPackage;
    }
  }
  if (!parcels.length) throw new ConflictException('В заказе нет товаров для доставки.');
  return parcels;
}
