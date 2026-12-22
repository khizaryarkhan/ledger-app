"use client";

/**
 * Customer materials: the kinds of goods your customers send you (their fabric, their parts). The screen IS the Products & Services
 * register in its customer mode (components/products-register.tsx), so the two look and work the same. An item here is never yours to
 * buy, sell or cost. It is created here and stays here: items do not move between this list and Products & Services, either way.
 */

import { ProductsRegister } from "@/components/products-register";

export function CustomerMaterials() {
  return <ProductsRegister customerMaterials />;
}
