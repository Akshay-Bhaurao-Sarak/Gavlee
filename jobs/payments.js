const Order = require("../models/order");
const { confirmCapture } = require("../routes/razorpay");
const { commitStock, expireReservation } = require("../utils/inventory");
const minute = 60000;

// Never repeat a provider order creation or infer failure from an empty list.
// An unknown provider ID requires receipt review by the store.
async function fetchPayments(id) {
    const { RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: secret } = process.env;
    if (!key || !secret) throw new Error("Payment credentials missing");
    const response = await fetch("https://api.razorpay.com/v1/orders/" + encodeURIComponent(id) + "/payments", {
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: "Basic " + Buffer.from(key + ":" + secret).toString("base64") },
    });
    if (!response.ok) throw new Error("Payment lookup failed");
    const { items, count } = await response.json();
    if (!Array.isArray(items) || count !== items.length) throw new Error("Unexpected payment response");
    return items;
}

async function reconcile(finishDrop, lookup = fetchPayments, now = Date.now()) {
    const counts = { checked: 0, recovered: 0, released: 0, errors: 0 };
    for (let i = 0; i < 20; i++) {
        // Claim one receipt at a time. A crash leaves it eligible on a later pass.
        const order = await Order.findOneAndUpdate(
            {
                paymentMethod: "online",
                $and: [
                    {
                        $or: [
                            { status: "pending", razorpayOrderId: { $type: "string" } },
                            {
                                status: "pending",
                                providerStarted: false,
                                reservationUntil: { $lte: new Date(now) },
                            },
                            {
                                status: "expired",
                                razorpayOrderId: { $type: "string" },
                                releasedAt: { $gt: new Date(now - 7 * 86400000) },
                            },
                        ],
                    },
                ],
                createdAt: { $lte: new Date(now - 2 * minute) },
                $or: [{ nextCheck: null }, { nextCheck: { $lte: new Date(now) } }],
            },
            { $set: { nextCheck: new Date(now + 5 * minute) } },
            { sort: { nextCheck: 1, createdAt: 1 }, returnDocument: "after", timestamps: false },
        );
        if (!order) break;
        counts.checked++;
        try {
            if (!order.razorpayOrderId) {
                if (await expireReservation(order, now)) counts.released++;
                continue;
            }
            await commitStock(order);
            const payments = await lookup(order.razorpayOrderId);
            const paid = payments.find(
                (p) =>
                    p?.order_id === order.razorpayOrderId &&
                    typeof p.id === "string" &&
                    p.id &&
                    p.status === "captured" &&
                    p.currency === "INR" &&
                    p.amount === Math.round(order.total * 100),
            );
            if (paid) {
                const result = await confirmCapture(order, paid.id);
                if (result === "conflict") throw new Error("Conflicting receipt");
                if (result === "placed") {
                    counts.recovered++;
                    await finishDrop(order);
                }
            } else if (
                order.status === "pending" &&
                order.reservationUntil &&
                order.reservationUntil <= now &&
                payments.every(
                    (p) =>
                        p?.order_id === order.razorpayOrderId &&
                        p.status === "failed" &&
                        p.captured !== true &&
                        typeof p.id === "string" &&
                        p.id,
                )
            ) {
                if (await expireReservation(order, now)) counts.released++;
            } else if (now - order.createdAt > 60 * minute || order.status === "expired") {
                await Order.updateOne(
                    { _id: order._id, status: order.status },
                    { nextCheck: new Date(now + 360 * minute) },
                    { timestamps: false },
                );
            }
        } catch (error) {
            counts.errors++;
            console.error(
                JSON.stringify({ job: "payment-review", reference: order.reference, error: error.name }),
            );
        }
    }
    return counts;
}

function start(finishDrop) {
    async function tick() {
        try {
            const counts = await reconcile(finishDrop);
            if (counts.checked) console.log(JSON.stringify({ job: "payments", ...counts }));
        } catch (error) {
            console.error("Payment scan failed", error.name);
        } finally {
            setTimeout(tick, minute).unref();
        }
    }
    void tick();
}

module.exports = { reconcile, start };
