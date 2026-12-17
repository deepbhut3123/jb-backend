export function documentTotals(items, freightPacking = 0, taxableAmount) {
  const subtotal = Number(items.reduce((sum, item) => sum + Number(item.lineTotal ?? Number(item.quantity || 0) * Number(item.unitPrice || 0)), 0).toFixed(2));
  const taxable = taxableAmount === undefined ? subtotal + freightPacking : Number(taxableAmount);
  const discountFactor = subtotal > 0 ? Math.max(taxable - freightPacking, 0) / subtotal : 1;
  const productTax = items.reduce((sum, item) => sum + Number(item.lineTotal ?? Number(item.quantity || 0) * Number(item.unitPrice || 0)) * discountFactor * Number(item.taxRate ?? 18) / 100, 0);
  const taxAmount = Number((productTax + freightPacking * 0.18).toFixed(2));
  return { subtotal, taxAmount, amount: Number((taxable + taxAmount).toFixed(2)) };
}

export function normalizeGeneralDiscount(body, productsAmount) {
  const useAmount = body.generalDiscountMode === 'amount' || (body.generalDiscountMode == null && body.generalDiscountAmount != null && body.generalDiscountPercent == null);
  const requested = Number(useAmount ? body.generalDiscountAmount ?? 0 : body.generalDiscountPercent ?? 0);
  const valid = Number.isFinite(requested) && requested >= 0 && requested <= (useAmount ? productsAmount : 100);
  const generalDiscountAmount = valid ? Number((useAmount ? requested : productsAmount * requested / 100).toFixed(2)) : 0;
  return {
    generalDiscountAmount,
    generalDiscountPercent: productsAmount > 0 ? Number((generalDiscountAmount / productsAmount * 100).toFixed(6)) : 0,
    invalidGeneralDiscount: !valid,
  };
}

export function savedGeneralDiscount(document) {
  if (document.generalDiscountAmount != null) return Number(document.generalDiscountAmount);
  if (document.taxAmount == null) return 0;
  const productsAmount = (document.items || []).reduce((sum, item) => sum + Number(item.lineTotal || 0), 0);
  return Math.max(Number((productsAmount + Number(document.freightPacking || 0) - (Number(document.amount || 0) - Number(document.taxAmount))).toFixed(2)), 0);
}
