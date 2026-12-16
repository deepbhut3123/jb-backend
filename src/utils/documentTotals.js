export function documentTotals(items, freightPacking = 0, taxableAmount) {
  const subtotal = Number(items.reduce((sum, item) => sum + Number(item.lineTotal ?? Number(item.quantity || 0) * Number(item.unitPrice || 0)), 0).toFixed(2));
  const taxable = taxableAmount === undefined ? subtotal + freightPacking : Number(taxableAmount);
  const discountFactor = subtotal > 0 ? Math.max(taxable - freightPacking, 0) / subtotal : 1;
  const productTax = items.reduce((sum, item) => sum + Number(item.lineTotal ?? Number(item.quantity || 0) * Number(item.unitPrice || 0)) * discountFactor * Number(item.taxRate ?? 18) / 100, 0);
  const taxAmount = Number((productTax + freightPacking * 0.18).toFixed(2));
  return { subtotal, taxAmount, amount: Number((taxable + taxAmount).toFixed(2)) };
}
