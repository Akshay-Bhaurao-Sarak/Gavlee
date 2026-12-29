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
        reorder: Math.max(0, Math.ceil(3 * daily - available + atRisk)),
        risk: Math.ceil(atRisk * 2) / 2,
        discarded: product.discarded || 0,
    };
}

async function plan(now = Date.now()) {
    const offset = 330 * 60000;
    const today = Math.floor((now + offset) / day) * day - offset;
    const totals = await Order.aggregate([
        { $match: { status: "completed", createdAt: { $gte: new Date(today - 14 * day), $lt: new Date(today) } } },
        { $unwind: "$items" },
        { $group: { _id: "$items.listing", sold: { $sum: "$items.quantity" } } },
    ]);
    const sales = new Map(totals.map((row) => [String(row._id), row.sold]));
    const products = await Listing.find().select("title stock batches discarded").lean();
    return products
        .map((p) => estimate(p, sales.get(String(p._id)) || 0, now))
        .filter((p) => p.risk || p.reorder || p.discarded)
        .sort((a, b) => b.risk - a.risk || b.reorder - a.reorder);
}

module.exports = { estimate, plan };
