const gstPercent = 5;
const taxPaise = subtotalPaise => Math.round(subtotalPaise * gstPercent / 100);

// Price only the specific FEFO units assigned to this order. Variants sharing
// a product consume the assigned lots in cart order. Milk plans have their own rate.
function applyBatchDiscounts(order) {
    if (!order.allocations.some((lot) => lot.discountPercent > 0)) return;
    const remaining = order.allocations.map((lot) => lot.units);
    let subtotal = 0,
        savings = 0;
    for (const item of order.items) {
        let left = item.quantity,
            weighted = 0;
        for (const [index, lot] of order.allocations.entries()) {
            if (!left) break;
            if (String(lot.listing) !== String(item.listing)) continue;
            const used = Math.min(left, remaining[index]);
            remaining[index] -= used;
            left -= used;
            weighted += used * (lot.discountPercent || 0);
        }
        const discount = Math.round(item.unitPrice * weighted);
        const net = Math.round(item.unitPrice * item.quantity * 100) - discount;
        item.discountPaise = discount;
        savings += discount;
        subtotal += net;
    }
    order.discountPaise = savings;
    order.subtotal = subtotal / 100;
    const gst = taxPaise(subtotal);
    order.gst = gst / 100;
    order.total = (subtotal + gst + Math.round(order.shipping * 100)) / 100;
}
module.exports = { applyBatchDiscounts, gstPercent, taxPaise };
