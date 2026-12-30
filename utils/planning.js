const Listing = require("../models/listing");
const Order = require("../models/order");
const day = 86400000;

// Use fulfilled demand only. Today's incomplete sales are excluded (IST).
function estimate(product, sold, now) {
    const daily = sold / 14;
    let available = product.stock || 0;
    let dated = 0,
        atRisk = 0;
    for (const lot of [...product.batches].sort((a, b) => a.expiresAt - b.expiresAt)) {
        if (lot.expiresAt <= now) {
            available -= lot.units;
            continue;
        }
        dated += lot.units;
        atRisk = Math.max(atRisk, dated - daily * ((lot.expiresAt - now) / day));
    }
    return {
        id: product._id,
        title: product.title,
        daily: Number(daily.toFixed(2)),
        demand: Math.ceil(3 * daily * 2) / 2,
        available,
        expired: (product.stock || 0) - available,
        reorder: Math.max(0, Math.ceil(3 * daily - available + atRisk)),
        risk: Math.ceil(atRisk * 2) / 2,
        discarded: product.discarded || 0,
    };
}

async function salesByProduct(now, id) {
    const offset = 330 * 60000;
    const today = Math.floor((now + offset) / day) * day - offset;
    const totals = await Order.aggregate([
        { $match: { status: "completed", createdAt: { $gte: new Date(today - 14 * day), $lt: new Date(today) } } },
        { $unwind: "$items" },
        ...(id ? [{ $match: { "items.listing": id } }] : []),
        { $group: { _id: "$items.listing", sold: { $sum: "$items.quantity" } } },
    ]);
    return new Map(totals.map(row => [String(row._id), row.sold]));
}

async function plan(now = Date.now()) {
    const [sales, products] = await Promise.all([
        salesByProduct(now),
        Listing.find().select("title stock batches discarded hidden").sort({ _id: 1 }).lean(),
    ]);
    return products.map(product => {
        const next = product.batches.filter(b => b.units > 0 && b.expiresAt > now)
            .sort((a, b) => a.expiresAt - b.expiresAt)[0];
        return {
            ...estimate(product, sales.get(String(product._id)) || 0, now),
            hidden: product.hidden,
            next: next?.expiresAt,
            soon: Boolean(next && next.expiresAt - now <= 2 * day),
        };
    });
}

const filters = {
    available: row => row.available > 0,
    soon: row => row.soon,
    reorder: row => row.reorder > 0,
    expired: row => row.expired > 0,
    low: row => row.available <= 5,
};

function overview(rows, filter, after) {
    const counts = {};
    for (const [key, matches] of Object.entries(filters)) counts[key] = rows.filter(matches).length;
    const selected = filter ? rows.filter(filters[filter]) : rows;
    const page = after ? selected.filter(row => String(row.id) > after.toLowerCase()) : selected;
    return { counts, filter, after, rows: page.slice(0, 40), more: page.length > 40, total: selected.length };
}

async function details(product, active, now = Date.now()) {
    const [sales, orders] = await Promise.all([
        salesByProduct(now, product._id),
        Order.find({ "items.listing": product._id, $or: [
            { status: { $in: active } }, { _id: { $in: product.stockHolds || [] } },
        ] }).select("status items.listing items.quantity").lean(),
    ]);
    const result = estimate(product, sales.get(String(product._id)) || 0, now);
    result.queued = result.reserved = 0;
    for (const order of orders) {
        const key = active.includes(order.status) ? "queued" : "reserved";
        for (const line of order.items) {
            if (String(line.listing) === String(product._id)) result[key] += line.quantity;
        }
    }
    return result;
}

module.exports = { estimate, plan, details, filters, overview };
