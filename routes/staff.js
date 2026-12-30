const Order = require("../models/order");
const Account = require("../models/account");
const catalog = require("../utils/catalog");
const milk = require("../jobs/milk");
const { takeStock, StockError } = require("../utils/inventory");
const active = ["placed", "preparing", "packed", "out for delivery", "ready for pickup"];
const day = date => date.toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" });
function nextStatus(order) {
    return { placed: "preparing", preparing: "packed", packed: order.fulfillment === "pickup" ? "ready for pickup" : "out for delivery",
        "ready for pickup": "completed", "out for delivery": "completed" }[order.status];
}
async function overview(section, customers, scope, orders) {
    const today = day(new Date());
    const tomorrow = day(new Date(Date.now() + 86400000));
    const totals = section === "payments" && scope ? await Order.aggregate([
        { $match: { ...scope, createdAt: { $gte: new Date(today + "T00:00:00+05:30"), $lt: new Date(tomorrow + "T00:00:00+05:30") },
            status: { $in: [...active, "completed"] } } },
        { $group: { _id: "$paymentMethod", amount: { $sum: "$total" } } },
    ]) : [];
    const queue = new Map();
    for (const order of orders) {
        for (const line of order.items) {
            const id = String(line.listing);
            if (!queue.has(id)) queue.set(id, new Map());
            const rows = queue.get(id);
            rows.set(order, (rows.get(order) || 0) + line.quantity);
        }
    }
    function elapsed(start) {
        if (!milk.validDay(start)) return "Unknown";
        if (start > today) return "—";
        const [y, m, d] = today.split("-").map(Number);
        const [year, month, date] = start.split("-").map(Number);
        const months = (y - year) * 12 + m - month - Number(d < date);
        return months === 0 ? "< 1 month" : months + (months === 1 ? " month" : " months");
    }
    function planInfo(plan) {
        const type = plan.period || (plan.monthly ? "Monthly" : "Ongoing");
        const status = plan.inactive || plan.start > today ? "Deactivated" : plan.paused ? "Paused" : "Active";
        let from = plan.start, until = "No end date";
        if (type !== "Ongoing" && milk.validDay(from)) {
            const start = new Date(from);
            const date = start.getUTCDate();
            const cycle = n => {
                const next = new Date(start);
                if (type === "Weekly") next.setUTCDate(date + 7 * n);
                else {
                    next.setUTCMonth(start.getUTCMonth() + n * (type === "Yearly" ? 12 : 1), 1);
                    const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0));
                    next.setUTCDate(Math.min(date, last.getUTCDate()));
                }
                return next;
            };
            let n = 1;
            if (!plan.inactive) {
                const now = new Date(today);
                const months = (now.getUTCFullYear() - start.getUTCFullYear()) * 12 + now.getUTCMonth() - start.getUTCMonth();
                n = Math.max(1, type === "Weekly" ? Math.floor((now - start) / 604800000) + 1 :
                    Math.floor(months / (type === "Yearly" ? 12 : 1)) + 1);
                if (n > 1 && cycle(n - 1) > now) n--;
            }
            from = cycle(n - 1).toISOString().slice(0, 10);
            until = new Date(cycle(n) - 86400000).toISOString().slice(0, 10);
        }
        let litres = 0;
        if (status === "Active" && !plan.skipDates?.includes(tomorrow)) litres = plan.litres;
        return { type, status, from, until, litres };
    }
    return { today, tomorrow, totals, nextStatus, queue, elapsed, planInfo };
}

async function refund(reference, staff) {
    const { RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: secret } = process.env;
    if (!key || !secret) return 503;
    // Claim once before sending. An ambiguous network result needs provider review.
    const order = await Order.findOneAndUpdate({ reference, status: "payment-review", paymentMethod: "online",
        razorpayPaymentId: /^pay_[a-zA-Z0-9]+$/, refundState: null, total: { $gt: 0 } },
    { refundState: "Check provider", handledBy: staff });
    if (!order) return 409;
    const amount = Math.round(order.total * 100);
    try {
        const response = await fetch("https://api.razorpay.com/v1/payments/" + order.razorpayPaymentId + "/refund", {
            method: "POST", signal: AbortSignal.timeout(10000),
            headers: { Authorization: "Basic " + Buffer.from(key + ":" + secret).toString("base64"), "Content-Type": "application/json" },
            body: JSON.stringify({ amount, receipt: String(order._id) }),
        });
        if (!response.ok) return 502;
        const data = await response.json();
        if (!data.id || data.payment_id !== order.razorpayPaymentId || data.amount !== amount) return 502;
        await Order.updateOne({ _id: order._id }, { refundId: data.id, refundState: data.status || "Submitted" });
        return 303;
    } catch { return 502; }
}

async function remedy(b, staff) {
    const replacement = b.action === "replace";
    const reference = String(b.reference || "");
    const report = b.report && String(b.report);
    if ((replacement && !report) || (report && !/^[a-f0-9]{24}$/i.test(report))) return 400;
    const changed = new Set();
    try {
        await Order.db.transaction(async session => {
            const order = await Order.findOne({ reference, status: "completed", account: { $ne: null },
                total: { $gt: 0 }, remedy: null }).session(session);
            if (!order) throw new StockError();
            const customer = await Account.findById(order.account).session(session);
            const ticket = report && customer?.reports.id(report);
            if (!customer || (report && (!ticket || ticket.resolved || ticket.reference !== reference))) throw new StockError();
            order.handledBy = staff;
            order.remedy = replacement ? "Replacement" : "Wallet credit";
            if (replacement) {
                const allocations = [];
                for (const item of order.items) {
                    const lots = await takeStock(item.listing, item.quantity, { session });
                    if (!lots) throw new StockError();
                    allocations.push(...lots);
                    changed.add(String(item.listing));
                }
                await Order.create([{ account: customer._id, reference: "R-" + reference, customer: order.customer,
                    address: order.address, fulfillment: order.fulfillment, items: order.items.map(i => ({ ...i.toObject(), unitPrice: 0, discountPaise: 0 })),
                    paymentMethod: "wallet", allocations, subtotal: 0, gst: 0, shipping: 0, total: 0 }], { session });
            } else {
                const amount = report ? Math.round(order.total * 100) : Math.round(Number(b.amount) * 100);
                if (!Number.isSafeInteger(amount) || amount < 1 || amount > Math.round(order.total * 100)) throw new StockError();
                customer.balancePaise += amount;
                order.creditPaise = amount;
            }
            if (ticket) { ticket.resolved = true; ticket.resolution = order.remedy; }
            await customer.save({ session });
            await order.save({ session });
        });
    } catch (e) {
        if (e instanceof StockError || e.code === 11000) return 409;
        throw e;
    }
    for (const id of changed) await catalog.stockChanged(id);
    return 303;
}

async function update(req, res) {
    const b = req.body;
    const staff = res.locals.member._id;
    const reference = String(b.reference || "");
    if (b.action === "refund") return req.app.locals.demo || b.confirm !== "yes" ? 403 : refund(reference, staff);
    if (["credit", "replace"].includes(b.action)) return req.app.locals.transactions ? remedy(b, staff) : 503;
    if (b.action === "retry") {
        if (!req.app.locals.milkEnabled || !/^[a-f0-9]{24}$/i.test(String(b.customer))) return 403;
        return await milk.retryFailed(b.customer) ? 303 : 409;
    }
    if (b.report) {
        if (!/^[a-f0-9]{24}$/i.test(String(b.report))) return 400;
        if (!["resolve", "reply", "invalid", "reopen"].includes(b.action)) return 400;
        const text = typeof b.reply === "string" ? b.reply.trim() : "";
        if (b.action === "reply" && (!text || text.length > 1200)) return 400;
        const reopening = b.action === "reopen";
        let change;
        if (b.action === "reply") change = { $push: { "reports.$.replies": { author: "manager", text, sent: new Date() } } };
        else if (reopening) change = { $set: { "reports.$.resolved": false }, $unset: { "reports.$.resolution": 1 } };
        else change = { $set: { "reports.$.resolved": true, "reports.$.resolution": b.action === "invalid" ? "Invalid" : "Resolved" } };
        const result = await Account.updateOne({ reports: { $elemMatch: { _id: String(b.report), resolved: reopening } } },
            { ...change, $inc: { __v: 1 } });
        return result.modifiedCount ? 303 : 409;
    }
    const order = await Order.findOne({ reference, status: { $in: active } });
    const queueForm = b.action === "queue";
    if (!order || (b.status !== order.status && b.status !== nextStatus(order))) return 409;
    if (queueForm && (b.orderId !== order.id || b.previousStatus !== order.status ||
        b.previousRider !== (order.rider || ""))) return 409;
    const pickup = order.fulfillment === "pickup";
    const rider = !pickup && typeof b.rider === "string" ? b.rider.trim() : order.rider || "";
    if (rider.length > 80 || (b.status === "out for delivery" && !rider)) return 400;
    if (b.status === order.status && rider === (order.rider || "")) return 422;
    const result = await Order.updateOne({ _id: order._id, status: order.status, rider: order.rider ?? null },
        { status: b.status, ...(pickup ? {} : { rider }) });
    return result.modifiedCount ? 303 : 409;
}
module.exports = { active, overview, update };
