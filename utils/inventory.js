const Listing = require("../models/listing");
const Order = require("../models/order");

const { MinHeap } = require("./structures");
const catalog = require("./catalog");
const { applyBatchDiscounts } = require("./discounts");

class StockError extends Error {}

// Flavours, pickup and delivery lines draw from the same product counter.
function quantities(items) {
    const products = new Map();
    for (const { listing, quantity, title } of items) {
        const id = String(listing);
        const units = (products.get(id)?.units || 0) + quantity;
        products.set(id, { id, title, units });
    }
    return [...products.values()].sort((a, b) => a.id.localeCompare(b.id));
}

// Always allocate against a fresh database snapshot. The dashboard heaps
// are advisory and may belong to another process or a previous transaction.
function allocate(product, units, now) {
    if (!product || catalog.available(product, now) < units) return null;
    const queue = new MinHeap();
    product.batches.forEach((batch, index) => {
        if (batch.units > 0 && batch.expiresAt > now)
            queue.push({ id: index, key: Number(batch.expiresAt), batch });
    });
    const increments = { stock: -units, __v: 1 };
    const allocations = [];
    while (units && queue.peek()) {
        const { id, batch } = queue.pop();
        const take = Math.min(units, batch.units);
        increments[`batches.${id}.units`] = -take;
        allocations.push({ listing: product._id, batch: batch._id, code: batch.code, units: take, expiresAt: batch.expiresAt,
            discountPercent: batch.expiresAt - now <= 48 * 3600000 ? batch.discountPercent : 0 });
        units -= take;
    }
    return { increments, allocations };
}

async function takeStock(id, units, { hold, session, now = new Date() }) {
    for (let attempt = 0; attempt < 12; attempt++) {
        const product = await Listing.findById(id).select("stock batches hidden __v").session(session || null);
        const plan = product?.hidden ? null : allocate(product, units, now);
        if (!plan) return null;
        // All changes to batch positions or quantities bump the version.
        const filter = { _id: id, stock: { $gte: units }, __v: product.__v ?? null };
        const update = { $inc: plan.increments };
        if (hold) {
            filter.stockHolds = { $ne: hold };
            update.$addToSet = { stockHolds: hold };
        }
        const result = await Listing.updateOne(filter, update, { session });
        if (result.modifiedCount) return plan.allocations;
    }
    throw new StockError("Stock is changing. Please retry checkout.");
}

// Queue overlapping carts in this process to limit transaction conflicts.
// Different products proceed independently. Database checks still enforce
// inventory across processes, scheduled deliveries and staff changes.
const inFlight = new Map();
async function createCheckout(data, transactions) {
    const lines = quantities(data.items);
    const blockers = new Set(lines.map(line => inFlight.get(line.id)).filter(Boolean));
    const { promise, resolve } = Promise.withResolvers();
    for (const line of lines) inFlight.set(line.id, promise);
    try {
        if (blockers.size) {
            await Promise.all(blockers);
            // Avoid starting a write transaction for a depleted product.
            const ids = lines.map(line => line.id);
            const current = await Listing.find({ _id: { $in: ids } }).select("stock batches").lean();
            const stock = new Map(current.map(p => [String(p._id), catalog.available(p)]));
            const short = lines.find(line => (stock.get(line.id) || 0) < line.units);
            if (short) throw new StockError(`Not enough stock for ${short.title}. Please update your cart.`);
        }
        return await persistCheckout(data, transactions, lines);
    } finally {
        for (const line of lines) if (inFlight.get(line.id) === promise) inFlight.delete(line.id);
        resolve();
    }
}

// The transaction callback can be retried. Keep network calls and cache
// invalidation outside it and create a fresh document for every attempt.
async function persistCheckout(data, transactions, lines) {
    const online = data.paymentMethod === "online";
    if (!transactions) {
        const order = await Order.create(data);
        await reserveStock(order);
        if (!online) {
            order.status = "placed";
            await order.save();
            await commitStock(order);
        }
        return order;
    }
    if (online) {
        data.reservationUntil = new Date(Date.now() + 30 * 60000);
        data.providerStarted = false;
    }
    const order = await Order.db.transaction(async session => {
        const draft = new Order(data);
        await draft.save({ session });
        for (const { id, units, title } of lines) {
            const lots = await takeStock(id, units, { session, hold: online ? draft._id : undefined });
            if (!lots) throw new StockError(`Not enough stock for ${title}. Please update your cart.`);
            draft.allocations.push(...lots);
        }
        applyBatchDiscounts(draft);
        if (!online) draft.status = "placed";
        await draft.save({ session });
        return draft;
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
    order.$session(null);
    for (const { id } of lines) {
        await catalog.stockChanged(id).catch(error => console.error("Stock refresh failed", error.name));
    }
    return order;
}

async function reserveStock(order) {
    try {
        for (const { id, units, title } of quantities(order.items)) {
            const allocations = await takeStock(id, units, { hold: order._id });
            if (!allocations) throw new StockError(`Not enough stock for ${title}. Please update your cart.`);
            order.allocations.push(...allocations);
            await catalog.stockChanged(id);
        }
        applyBatchDiscounts(order);
        if (order.allocations.length) await order.save();
    } catch (error) {
        await releaseStock(order);
        throw error;
    }
}

async function releaseStock(order) {
    const lines = quantities(order.items);
    const pending = { _id: order._id, status: "pending", razorpayOrderId: null, razorpayPaymentId: null };
    // Only transaction-backed online checkouts have a reservation deadline.
    // Compete with a capture on the order before restoring any product.
    if (order.reservationUntil) {
        await Order.db.transaction(async session => {
            const removed = await Order.deleteOne(pending, { session });
            if (!removed.deletedCount) throw new StockError("Payment state changed. Check your order before retrying.");
            for (const line of lines) {
                if (!await restoreHold(order, line, session))
                    throw new StockError("Incomplete stock reservation. Contact the store before retrying.");
            }
        }, { writeConcern: { w: "majority" } });
        for (const { id } of lines) await catalog.stockChanged(id);
        return;
    }
    for (const line of lines) {
        if (await restoreHold(order, line)) await catalog.stockChanged(line.id);
    }
    await Order.deleteOne(pending);
}

async function restoreHold(order, { id, units }, session) {
    const increments = { stock: units, __v: 1 };
    const filters = [];
    for (const allocation of order.allocations.filter(a => String(a.listing) === id)) {
        const name = "lot" + filters.length;
        increments[`batches.$[${name}].units`] = allocation.units;
        filters.push({ [name + "._id"]: allocation.batch });
    }
    const result = await Listing.updateOne(
        { _id: id, stockHolds: order._id },
        { $inc: increments, $pull: { stockHolds: order._id } },
        { arrayFilters: filters, session }
    );
    return result.modifiedCount;
}

// Remove temporary rollback markers. The stock remains allocated, including
// during uncertain payment setup. Capture callbacks never decrement it again.
async function commitStock(order) {
    const ids = order.items.map(item => item.listing);
    await Listing.updateMany({ _id: { $in: ids }, stockHolds: order._id },
        { $pull: { stockHolds: order._id } });
}

// A late capture and an expiry compete for the same pending order. Restock
// only inside the winning transaction, never by adding lots to undated stock.
async function expireReservation(order, now) {
    const lines = quantities(order.items);
    const released = await Order.db.transaction(async session => {
        const result = await Order.updateOne({
            _id: order._id, status: "pending", paymentMethod: "online",
            reservationUntil: { $lte: new Date(now) }, razorpayPaymentId: null,
            ...(order.razorpayOrderId ? { razorpayOrderId: order.razorpayOrderId } :
                { providerStarted: false, razorpayOrderId: null }),
        }, { $set: { status: "expired", releasedAt: new Date(now), nextCheck: new Date(now + 3600000) } }, { session });
        if (!result.modifiedCount) return false;
        for (const { id, units } of lines) {
            const product = await Listing.findById(id).session(session);
            if (!product) throw new StockError("Missing reserved product");
            const increments = { stock: units, __v: 1 };
            for (const lot of order.allocations.filter(a => String(a.listing) === id)) {
                const index = product.batches.findIndex(b => b._id.equals(lot.batch));
                if (index < 0) throw new StockError("Missing reserved batch");
                increments[`batches.${index}.units`] = lot.units;
            }
            await Listing.updateOne({ _id: id },
                { $inc: increments, $pull: { stockHolds: order._id } }, { session });
        }
        return true;
    }, { writeConcern: { w: "majority" } });
    if (released) for (const line of lines) await catalog.stockChanged(line.id);
    return released;
}

module.exports = { expireReservation, createCheckout, takeStock, releaseStock, commitStock, StockError };
