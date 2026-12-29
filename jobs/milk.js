const { takeStock } = require("../utils/inventory");
const catalog = require("../utils/catalog");
const cron = require("node-cron");
const mongoose = require("mongoose");
const MilkCashback = require("../models/milkCashback");
const Account = require("../models/account");
const Listing = require("../models/listing");
const Order = require("../models/order");

const timezone = "Asia/Kolkata";
const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const retryMinutes = [15, 30, 60];

function validDay(day) {
    return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
        Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

function due(plan, day) {
    if (!plan?.automatic || plan.paused || !validDay(plan.start) || plan.start > day ||
        plan.skipDates?.includes(day)) return false;
    const days = (Date.parse(day) - Date.parse(plan.start)) / 86400000;
    return plan.frequency === "Daily" || (plan.frequency === "Alternate days" && days % 2 === 0);
}

const discountBps = 350; // 3.5% off the regular price per litre.

function subscriptionPrice(product) {
    const regularPaise = Math.round(Number(product?.price) * 100);
    const scaled = regularPaise * (10000 - discountBps);
    if (!Number.isSafeInteger(scaled) || scaled <= 0) return null;
    return {
        regularPaise, ratePaise: Math.round(scaled / 10000),
        discountPercent: discountBps / 100,
    };
}

async function quote() {
    const product = await Listing.findOne({ title: "COW MILK", hidden: { $ne: true } }).sort({ _id: 1 }).lean();
    const price = subscriptionPrice(product);
    return price && { id: String(product._id), ...price };
}

async function deliver(id, day, now, session) {
    // Re-read the plan on every transaction retry, including after concurrent edits.
    const member = await Account.findById(id).session(session);
    if (!due(member?.milk, day)) return;
    const previous = member.milkRun;
    const sameDay = previous.day === day;
    if (previous.day > day || (sameDay && (previous.status !== "retry" || previous.nextAttempt > now))) return;
    const attempts = sameDay ? previous.attempts + 1 : 1;
    const plan = member.milk;
    const litres = plan.litres;
    const home = member.addresses[0];

    async function failed(reason) {
        const delay = retryMinutes[attempts - 1];
        const next = delay && new Date(now.getTime() + delay * 60000);
        const nextAttempt = next && next < new Date(day + "T08:00:00+05:30") ? next : undefined;
        member.milkRun = { day, attempts, reason, status: nextAttempt ? "retry" : "failed", nextAttempt };
        await member.save({ session });
    }

    if (!home?.area || !home.address || !Number.isInteger(litres * 2) || litres < 0.5 || litres > 20)
        return failed("Check the home address and milk quantity");
    const product = await Listing.findOne({ _id: plan.product, title: "COW MILK" }).session(session);
    const price = subscriptionPrice(product)?.ratePaise;
    if (!price || !Number.isSafeInteger(plan.ratePaise) || price > plan.ratePaise)
        return failed("Milk unavailable or price increased. Review your subscription");
    const amountPaise = Math.round(price * litres);
    if (!Number.isSafeInteger(amountPaise) || !Number.isSafeInteger(member.balancePaise) || member.balancePaise < amountPaise)
        return failed("Insufficient wallet balance");

    const allocations = await takeStock(product._id, litres, { session, now });
    if (!allocations) return failed("Insufficient milk stock");

    const reference = "MILK-" + day + "-" + member.id;
    const total = amountPaise / 100;
    member.balancePaise -= amountPaise;
    member.milkRun = { day, attempts, status: "placed", reference, amountPaise };
    await member.save({ session });
    await new Order({
        ...(plan.monthly ? { cashbackBasePaise: amountPaise, cashbackPending: true } : {}),
        allocations, reference, account: id, milkDay: day, paymentMethod: "wallet", fulfillment: "delivery",
        customer: { name: member.name, phone: member.phone, email: member.email },
        address: member.deliveryAddress, deliveryPoint: { lat: home.lat, lng: home.lng },
        items: [{ listing: product._id, title: product.title, image: product.image,
            quantity: litres, unitPrice: price / 100, fulfillment: "delivery" }],
        subtotal: total, gst: 0, shipping: 0, total, status: "placed",
    }).save({ session });
    return product._id;
}

async function runMorning(now = new Date()) {
    const [day, hour] = clock.format(now).split(" ");
    if (!(Number(hour) >= 5 && Number(hour) < 8)) return;
    await Order.init();
    const candidates = Account.find({
        "milk.automatic": true, "milk.paused": { $ne: true }, "milk.start": { $lte: day },
        "milk.skipDates": { $ne: day },
        $or: [
            { "milkRun.day": { $ne: day } },
            { "milkRun.status": "retry", "milkRun.nextAttempt": { $lte: now } },
        ],
    }).select("milk").lean().cursor();
    for await (const member of candidates) {
        if (!due(member.milk, day)) continue;
        try {
            const changed = await mongoose.connection.transaction(session => deliver(member._id, day, now, session),
                { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
            if (changed) await catalog.stockChanged(changed);
        } catch (error) {
            // Uncommitted work remains eligible on the next tick.
            console.error("Milk delivery transaction failed", member._id, error.name, error.code);
        }
    }
}

// Midnight IST closes the previous calendar month. Only successful monthly
// wallet debits get a pending marker, in the same transaction as the charge.
async function settleCashback(now = new Date()) {
    const cutoff = clock.format(now).slice(0, 7) + "-01";
    await MilkCashback.init();
    const eligible = { paymentMethod: "wallet", cashbackPending: true };
    const groups = Order.aggregate([
        { $match: { ...eligible, milkDay: { $lt: cutoff } } },
        { $group: { _id: { account: "$account", month: { $substrBytes: ["$milkDay", 0, 7] } } } },
    ]).cursor();
    for await (const { _id: { account, month } } of groups) {
        try {
            await mongoose.connection.transaction(async session => {
                const filter = { ...eligible, account, milkDay: { $gte: month + "-01", $lte: month + "-31" } };
                const orders = await Order.find(filter).select("cashbackBasePaise").session(session).lean();
                if (!orders.length) return;
                const paidPaise = orders.reduce((sum, order) => sum + order.cashbackBasePaise, 0);
                // Round 5% once on the month's total, never per delivery.
                const creditPaise = Math.round(paidPaise / 20);
                const wallet = await Account.updateOne({ _id: account },
                    { $inc: { balancePaise: creditPaise, __v: 1 } }, { session });
                if (!wallet.matchedCount) throw new Error("Missing wallet");
                await new MilkCashback({ account, month, deliveries: orders.length, paidPaise, creditPaise }).save({ session });
                await Order.updateMany({ _id: { $in: orders.map(order => order._id) } },
                    { $set: { cashbackPending: false } }, { session });
            }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
        } catch (error) {
            console.error("Milk cashback transaction failed", account, month, error.name, error.code);
        }
    }
}

function startScheduler() {
    function schedule(name, expression, run) {
        const task = cron.schedule(expression, async () => {
            try { await run(); }
            catch (error) { console.error(name, "scan failed", error.name, error.code); }
        }, { timezone, noOverlap: true, name });
        void task.execute().catch(error => console.error(name, "startup scan failed", error.name));
        return task;
    }
    const morning = schedule("morning-milk", "*/5 5-7 * * *", runMorning);
    const cashback = schedule("milk-cashback", "0 * * * *", settleCashback);
    return { destroy: () => Promise.all([morning.destroy(), cashback.destroy()]) };
}

async function retryFailed(id, now = new Date()) {
    const [day, hour] = clock.format(now).split(" ");
    if (+hour < 5 || +hour >= 8) return false;
    const result = await mongoose.connection.transaction(async session => {
        const member = await Account.findOne({ _id: id, "milkRun.day": day, "milkRun.status": { $in: ["retry", "failed"] } }).session(session);
        if (!due(member?.milk, day)) return null;
        member.milkRun.status = "retry";
        member.milkRun.nextAttempt = now;
        await member.save({ session });
        return { product: await deliver(id, day, now, session) };
    });
    if (result?.product) await catalog.stockChanged(result.product);
    return Boolean(result);
}

module.exports = { retryFailed, runMorning, settleCashback, startScheduler, quote, validDay, due };
