const Listing = require("../models/listing");
const Order = require("../models/order");

const { MinHeap } = require("./structures");
const catalog = require("./catalog");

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
        allocations.push({ listing: product._id, batch: batch._id, code: batch.code, units: take, expiresAt: batch.expiresAt });
        units -= take;
    }
    return { increments, allocations };
}

async function takeStock(id, units, { hold, session, now = new Date() }) {
    for (let attempt = 0; attempt < 12; attempt++) {
        const product = await Listing.findById(id).select("stock batches __v").session(session || null);
        const plan = allocate(product, units, now);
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

async function reserveStock(order) {
    try {
        for (const { id, units, title } of quantities(order.items)) {
            const allocations = await takeStock(id, units, { hold: order._id });
            if (!allocations) throw new StockError(`Not enough stock for ${title}. Please update your cart.`);
            order.allocations.push(...allocations);
            await catalog.stockChanged(id);
        }
        if (order.allocations.length) await order.save();
    } catch (error) {
        await releaseStock(order);
        throw error;
    }
}

async function releaseStock(order) {
    for (const { id, units } of quantities(order.items)) {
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
            { arrayFilters: filters }
        );
        if (result.modifiedCount) await catalog.stockChanged(id);
    }
    await Order.deleteOne({ _id: order._id, status: "pending", razorpayOrderId: null });
}

// Remove temporary rollback markers. The stock remains allocated, including
// during uncertain payment setup. Capture callbacks never decrement it again.
async function commitStock(order) {
    const ids = order.items.map(item => item.listing);
    await Listing.updateMany({ _id: { $in: ids }, stockHolds: order._id },
        { $pull: { stockHolds: order._id } });
}

module.exports = { takeStock, reserveStock, releaseStock, commitStock, StockError };
