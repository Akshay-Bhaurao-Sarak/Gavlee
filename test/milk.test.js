const test = require("node:test");
process.env.AUTH_MODE = "live";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const mongoose = require("mongoose");
const Account = require("../models/account");
const Listing = require("../models/listing");
const Order = require("../models/order");
const MilkCashback = require("../models/milkCashback");
const { runMorning, settleCashback, validDay, due, startScheduler } = require("../jobs/milk");

test("Calendar rules preserve alternate-day cadence", () => {
    const plan = { automatic: true, frequency: "Alternate days", start: "2028-02-28", skipDates: ["2028-03-01"] };
    assert.equal(validDay("2027-02-29"), false);
    assert.equal(due(plan, "2028-02-26"), false);
    assert.equal(due(plan, "2028-02-28"), true);
    assert.equal(due(plan, "2028-02-29"), false);
    assert.equal(due(plan, "2028-03-01"), false);
    assert.equal(due(plan, "2028-03-03"), true);
    assert.equal(due({ ...plan, paused: true }, "2028-03-03"), false);
    assert.equal(due({ ...plan, automatic: false }, "2028-03-03"), false);
});

test("Morning subscription transactions", { skip: !process.env.MILK_TEST_PORT }, async t => {
    const port = Number(process.env.MILK_TEST_PORT);
    const database = "milk_test_" + randomUUID();
    process.env.MONGODB_URI = "mongodb://127.0.0.1:" + port;
    require("../database-config").databaseName = database;
    const app = require("../app");
    app.locals.milkEnabled = true;
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.close();
        if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    const url = "http://127.0.0.1:" + server.address().port + "/account/milk";
    await fetch(url);
    assert.equal(mongoose.connection.name, database);
    assert.ok((await mongoose.connection.db.admin().command({ hello: 1 })).setName);
    const product = await Listing.create({ title: "COW MILK", stock: 5, price: "80", batches: [{ code: "fresh", units: 1, expiresAt: new Date("2027-01-02") }] });
    const plan = { frequency: "Daily", start: "2027-01-01", litres: 1.5, automatic: true, product: product.id, ratePaise: 7720 };
    const create = (balancePaise, milk) => Account.create({
        name: "Customer", email: randomUUID() + "@example.test", passwordHash: "test",
        addresses: [{ area: "Pune", address: "Home" }], balancePaise, milk,
    });
    const customer = await create(25000);
    const token = "a".repeat(64);
    await Account.updateOne({ _id: customer.id }, { session: require("node:crypto").createHash("sha256").update(token).digest("hex"), expires: new Date(Date.now()+600000) });
    const headers = { cookie: "gavleeSession=" + token, "Content-Type": "application/json" };
    const save = data => fetch(url, { method: "POST", redirect: "manual", headers, body: JSON.stringify({ ...plan, automatic: "on", ...data }) });
    const offer = await (await fetch(url, { headers })).text();
    assert.match(offer, /Automatically debit/);
    assert.ok(offer.includes("₹80.00/L") && offer.includes("₹77.20/L") && offer.includes("3.5% off"));
    assert.equal((await save({ ratePaise: 1 })).status, 400);
    assert.equal((await save({ skipDates: "2027-02-30" })).status, 400);
    assert.equal((await save({ skipDates: "2027-01-02" })).status, 303);
    const at = time => runMorning(new Date("2027-01-" + time + ":00+05:30"));
    const read = member => Account.findById(member.id);
    const stock = async () => (await Listing.findById(product.id)).stock;
    await at("01T04:59");
    assert.equal(await Order.countDocuments(), 0);
    await Promise.all(Array.from({ length: 6 }, () => at("01T05:00")));
    assert.equal(await Order.countDocuments(), 1);
    const order = await Order.findOne();
    assert.equal(order.items[0].unitPrice, 77.20);
    assert.equal(order.total, 115.80);
    assert.equal(order.allocations[0].code, "fresh");
    assert.equal(order.allocations[0].units, 1);
    assert.equal(order.address, "Home, Pune");
    assert.equal(order.paymentMethod, "wallet");
    assert.equal((await read(customer)).balancePaise, 13420);
    assert.equal(await stock(), 3.5);
    await at("02T05:00");
    assert.equal(await Order.countDocuments(), 1);
    assert.equal((await save({ paused: "on" })).status, 303);

    const low = await create(0, plan);
    await at("03T05:00");
    assert.equal((await read(low)).milkRun.status, "retry");
    await Account.updateOne({ _id: low.id }, { $inc: { balancePaise: 11580 } });
    await at("03T05:10");
    assert.equal(await Order.countDocuments(), 1);
    await Promise.all([at("03T05:15"), at("03T05:15")]);
    assert.equal((await read(low)).balancePaise, 0);
    assert.equal((await read(low)).milkRun.attempts, 2);
    assert.equal(await stock(), 2);
    assert.equal(await Order.countDocuments(), 2);

    for (const time of ["05:00", "05:15", "05:45", "06:45", "07:30"]) await at("04T" + time);
    assert.equal((await read(low)).milkRun.status, "failed");
    assert.equal((await read(low)).milkRun.attempts, 4);
    const { retryFailed } = require("../jobs/milk");
    assert.equal(await retryFailed(low.id, new Date("2027-01-04T07:55:00+05:30")), true);
    assert.equal((await read(low)).milkRun.attempts, 5);
    assert.equal(await retryFailed(low.id, new Date("2027-01-04T08:00:00+05:30")), false);
    const a = await create(11580, plan);
    const b = await create(11580, plan);
    await at("04T08:00");
    assert.equal(await Order.countDocuments(), 2);
    await Promise.all([at("05T05:00"), at("05T05:00")]);
    assert.equal(await stock(), 0.5);
    assert.equal((await read(a)).balancePaise + (await read(b)).balancePaise, 11580);
    assert.equal(await Order.countDocuments(), 3);
    await Account.updateMany({}, { $set: { "milk.paused": true } });
    // Simulate failure after the wallet and stock writes, before order persistence.
    const retry = await create(3860, { ...plan, ratePaise: 8000, litres: 0.5 });
    const failOnce = t.mock.method(Order.prototype, "save", async () => { throw new Error("Test order failure"); });
    const log = t.mock.method(console, "error", () => {});
    await at("06T05:00");
    assert.equal(log.mock.callCount(), 1);
    log.mock.restore();
    failOnce.mock.restore();
    assert.equal((await read(retry)).balancePaise, 3860);
    assert.equal(await stock(), 0.5);
    await at("06T05:05");
    assert.equal((await read(retry)).balancePaise, 0);
    assert.equal(await stock(), 0);
    assert.equal(await Order.countDocuments(), 4);
    await Account.updateMany({}, { $set: { "milk.paused": true } });
    await t.test("monthly cashback settles paid wallet deliveries once at midnight IST", async () => {
        assert.equal((await save({ term: "monthly", automatic: "" })).status, 400);
        await Listing.updateOne({ _id: product.id }, { stock: 5 });
        await Account.updateOne({ _id: customer.id }, { balancePaise: 30000 });
        assert.equal((await save({ term: "monthly", litres: 1, skipDates: "2027-01-30" })).status, 303);
        await at("29T05:00");
        await at("30T05:00");
        await at("31T05:00");
        assert.equal((await read(customer)).balancePaise, 14560);
        await settleCashback(new Date("2027-01-31T18:29:59Z"));
        assert.equal(await MilkCashback.countDocuments(), 0);

        // A late restart must leave February's delivery for February settlement.
        await runMorning(new Date("2027-02-01T05:00:00+05:30"));
        assert.equal((await read(customer)).balancePaise, 6840);
        assert.equal((await save({ action: "cancel" })).status, 303);
        const feb = new Date("2027-02-01T06:00:00+05:30");
        await Promise.all([settleCashback(feb), settleCashback(feb)]);
        await settleCashback(feb);
        assert.equal((await read(customer)).balancePaise, 7612);
        assert.equal(await MilkCashback.countDocuments(), 1);
        const credit = await MilkCashback.findOne();
        assert.equal(credit.month, "2027-01");
        assert.equal(credit.deliveries, 2);
        assert.equal(credit.paidPaise, 15440);
        assert.equal(credit.creditPaise, 772);
        const wallet = await (await fetch(url.replace("/milk", "/wallet"), { headers })).text();
        assert.ok(wallet.includes("+₹7.72"));
        await settleCashback(new Date("2027-03-01T00:00:00+05:30"));
        assert.equal((await read(customer)).balancePaise, 7998);
        assert.equal(await MilkCashback.countDocuments(), 2);
    });
    const task = startScheduler();
    await task.destroy();

    await t.test("catalog stream observes independent writes", {timeout: 12000}, async () => {
        const catalog = require("../utils/catalog");
        const stop = require("../jobs/catalogWatch").watchCatalog();
        async function until(check) {
            for (let i = 0; i < 100; i++) {
                if (check()) return;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            assert.fail("Catalog failed to observe update");
        }
        try {
            const product = await Listing.create({ title: "StreamTest", stock: 3, price: "42" });
            await until(() => catalog.search("StreamTest").length === 1);
            await Listing.updateOne({ _id: product._id }, { $inc: { stock: -1, __v: 1 } });
            await until(() => catalog.stockLevels()[product.id] === 2);
        } finally { await stop(); }
    });
});
