const test = require("node:test");
process.env.AUTH_MODE = "live";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { once } = require("node:events");
const mongoose = require("mongoose");
const Order = require("../models/order");

test("Signed capture receipts and checkout confirmation", async t => {
    const database = "gavlee_test_" + crypto.randomUUID();
    process.env.MONGODB_URI = "mongodb://127.0.0.1:" + Number(process.env.GAVLEE_TEST_PORT || 27017);
    require("../database-config").databaseName = database;
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET = crypto.randomUUID();
    const checkoutSecret = process.env.RAZORPAY_KEY_SECRET = crypto.randomUUID();
    process.env.RAZORPAY_KEY_ID = "test";
    const server = require("../app").listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.close();
        if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    const base = "http://127.0.0.1:" + server.address().port;
    const endpoint = "/api/webhooks/razorpay";
    const sign = (raw, key = secret) => crypto.createHmac("sha256", key).update(raw).digest("hex");
    const payment = n => ({
        id: "pay_" + n, order_id: "order_" + n, amount: 12550, currency: "INR", status: "captured",
    });
    const payload = entity => JSON.stringify({
        event: "payment.captured", payload: { payment: { entity } },
    }, null, 2) + "\n";
    async function post(path, body, headers = {}) {
        const response = await fetch(base + path, {
            method: "POST", body, headers: { "Content-Type": "application/json", ...headers },
        });
        await response.text();
        return response.status;
    }
    const send = (body, id, signature = sign(body), path = endpoint) => post(path, body, {
        "X-Razorpay-Signature": signature, "x-razorpay-event-id": id,
    });
    const verify = n => post("/orders/razorpay/verify", JSON.stringify({
        razorpayOrderId: "order_" + n, razorpayPaymentId: "pay_" + n,
        razorpaySignature: sign("order_" + n + "|pay_" + n, checkoutSecret),
    }));
    let providerCalls = 0;
    const original = global.fetch;
    t.mock.method(global, "fetch", (url, options) => {
        if (url.startsWith(base + "/")) return original(url, options);
        if (url === "https://api.razorpay.com/v1/orders") {
            providerCalls++;
            const request = JSON.parse(options.body);
            assert.equal(request.amount, 11800);
            assert.equal(request.currency, "INR");
            if (providerCalls === 3) return Response.json({ error: "Rejected" }, { status: 400 });
            if (providerCalls > 1) throw new Error("Simulated lost provider response");
            return Response.json({ ...request, id: "order_checkout" });
        }
        assert.match(url, /^https:\/\/api\.razorpay\.com\/v1\/payments\/pay_\d+$/);
        return Response.json(payment(url.split("_").at(-1)));
    });

    const raw = payload(payment(1));
    assert.equal(await send(raw.trim(), "evt_1", sign(raw)), 400);
    assert.equal(await send(raw, "evt_1", sign(raw) + "xx"), 400);
    assert.equal(await send(raw, ""), 400);
    assert.equal(await send("{", "evt_1"), 400);
    assert.equal(await send(payload({ ...payment(1), status: "authorized" }), "evt_1"), 400);
    assert.equal(await send(payload({ ...payment(1), currency: "USD" }), "evt_1"), 400);
    // An unmatched capture must remain retryable and cannot consume its event ID.
    assert.equal(await send(raw, "evt_1"), 503);
    for (let n = 1; n <= 4; n++) {
        await Order.create({
            reference: "REF" + n, razorpayOrderId: "order_" + n, status: "pending",
            customer: { name: "Test" }, paymentMethod: "online", fulfillment: "pickup",
            subtotal: 125.5, total: 125.5, shipping: 0, gst: 0,
        });
    }
    const read = n => Order.findOne({ reference: "REF" + n }).lean();
    assert.equal(await send(payload({ ...payment(1), amount: 1 }), "evt_1"), 409);
    assert.equal((await read(1)).status, "pending");

    // No checkout callback. A burst of webhook deliveries must place only one order.
    const retries = await Promise.all(Array.from({ length: 12 }, () => send(raw, "evt_1")));
    assert.ok(retries.every(code => code === 200));
    const first = await read(1);
    assert.equal(first.status, "placed");
    assert.equal(first.razorpayEventId, "evt_1");
    assert.equal(first.razorpayPaymentId, "pay_1");
    assert.equal(await send(raw, "evt_1", sign(raw), "/webhooks/razorpay"), 200);
    assert.deepEqual(await read(1), first);
    assert.equal(await send(payload(payment(2)), "evt_1"), 409);
    assert.equal(await send(payload({ ...payment(2), id: "pay_1" }), "evt_2"), 409);
    assert.equal((await read(2)).status, "pending");

    // Callback first, webhook first, and simultaneous confirmation.
    assert.equal(await verify(2), 200);
    await Order.updateOne({ reference: "REF2" }, { status: "completed" });
    assert.equal(await send(payload(payment(2)), "evt_2"), 200);
    assert.equal((await read(2)).status, "completed");
    assert.equal((await read(2)).razorpayEventId, "evt_2");
    assert.equal(await send(payload(payment(3)), "evt_3"), 200);
    assert.equal(await verify(3), 200);
    assert.deepEqual(await Promise.all([verify(4), send(payload(payment(4)), "evt_4")]), [200, 200]);
    assert.equal(await Order.countDocuments(), 4);
    assert.equal(await Order.countDocuments({ razorpayEventId: { $exists: true } }), 4);

    const Listing = require("../models/listing");
    const listing = await Listing.create({ title: "Milk", price: "100", stock: 3, storePickup: true });
    const cart = { items: [{ id: listing.id, quantity: 1, fulfillment: "pickup" }], paymentMethod: "online" };
    const key = crypto.randomUUID();
    const checkout = (body = cart, token = key) => fetch(base + "/orders", {
        method: "POST", body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", "Idempotency-Key": token },
    });
    assert.equal(await post("/orders", JSON.stringify(cart)), 400);
    const burst = await Promise.all(Array.from({ length: 10 }, () => checkout()));
    assert.equal(burst.filter(r => r.status === 201).length, 1);
    assert.ok(burst.every(r => [200, 201, 409].includes(r.status)));
    const created = await burst.find(r => r.status === 201).json();
    assert.equal(created.razorpayOrderId, "order_checkout");
    assert.deepEqual(await (await checkout()).json(), created);
    assert.equal((await checkout({ ...cart, paymentMethod: "pay-at-store" })).status, 409);
    assert.equal(await send(payload({ ...payment("checkout"), amount: 11800 }), "evt_checkout"), 200);
    const paid = await (await checkout()).json();
    assert.equal(paid.reference, created.reference);
    assert.equal(paid.online, undefined);
    assert.equal(providerCalls, 1);
    assert.equal(await Order.countDocuments(), 5);

    const lostKey = crypto.randomUUID();
    assert.equal((await checkout(cart, lostKey)).status, 502);
    assert.equal((await checkout(cart, lostKey)).status, 409);
    assert.equal(providerCalls, 2);
    const offline = { ...cart, paymentMethod: "pay-at-store" };
    const offlineKey = crypto.randomUUID();
    const placed = await checkout(offline, offlineKey);
    assert.equal(placed.status, 201);
    assert.deepEqual(await (await checkout(offline, offlineKey)).json(), await placed.json());
    assert.equal(await Order.countDocuments(), 7);
    const stock = async product => (await Listing.findById(product.id)).stock;
    assert.equal(await stock(listing), 0);
    assert.equal((await checkout(cart, crypto.randomUUID())).status, 409);
    assert.equal(providerCalls, 2);

    await t.test("a definite payment setup rejection releases all stock", async () => {
        const product = await Listing.create({ title: "Milk", price: "100", stock: 1, storePickup: true, batches: [{ code: "A", units: 1, expiresAt: new Date(Date.now()+86400000) }] });
        const body = { ...cart, items: [{ ...cart.items[0], id: product.id }] };
        assert.equal((await checkout(body, crypto.randomUUID())).status, 502);
        assert.equal(providerCalls, 3);
        assert.equal(await stock(product), 1);
        assert.equal((await Listing.findById(product.id)).batches[0].units, 1);
        assert.equal(await Order.countDocuments({ "items.listing": product.id }), 0);
    });

    await t.test("20 independent buyers compete for one unit", async () => {
        const milk = await Listing.create({ title: "Last milk", price: "40", stock: 1, storePickup: true });
        const body = { ...offline, items: [{ ...cart.items[0], id: milk.id }] };
        const attempts = await Promise.all(Array.from({ length: 20 }, () => checkout(body, crypto.randomUUID())));
        assert.equal(attempts.filter(r => r.status === 201).length, 1);
        assert.equal(attempts.filter(r => r.status === 409).length, 19);
        assert.equal(await stock(milk), 0);
        assert.equal(await Order.countDocuments({ "items.listing": milk.id }), 1);
    });

    await t.test("aggregate duplicate lines and unwind a partial cart", async () => {
        const paneer = await Listing.create({ title: "Paneer", price: "80", stock: 2, storePickup: true });
        const milk = await Listing.create({ title: "Milk", price: "40", stock: 1, storePickup: true });
        const line = { ...cart.items[0], id: paneer.id, quantity: 2 };
        const tooMany = { ...cart.items[0], id: milk.id, quantity: 2 };
        for (const items of [[line, line], [line, tooMany]]) {
            const result = await checkout({ ...offline, items }, crypto.randomUUID());
            assert.equal(result.status, 409);
            assert.match((await result.json()).error, /stock/);
            assert.equal(await stock(paneer), 2);
            assert.equal(await stock(milk), 1);
            assert.equal(await Listing.countDocuments({ "stockHolds.0": { $exists: true } }), 0);
            assert.equal(await Order.countDocuments({ "items.listing": paneer.id }), 0);
        }
    });

    await t.test("FEFO excludes expired units and splits a purchase across dated lots", async () => {
        const product = await Listing.create({
            title: "Curd", price: "40", stock: 6, storePickup: true,
            batches: [
                { code: "later", units: 3, expiresAt: new Date(Date.now()+86400000) },
                { code: "expired", units: 2, expiresAt: new Date(0) },
                { code: "first", units: 1, expiresAt: new Date(Date.now()+3600000) },
            ],
        });
        const buy = quantity => checkout({ ...offline, items: [{ ...cart.items[0], id: product.id, quantity }] }, crypto.randomUUID());
        assert.equal((await buy(5)).status, 409);
        assert.equal((await buy(3)).status, 201);
        const order = await Order.findOne({ "items.listing": product.id });
        assert.deepEqual(order.allocations.map(a => [a.code, a.units]), [["first",1],["later",2]]);
        assert.deepEqual((await Listing.findById(product.id)).batches.map(b => b.units), [1,2,0]);
        assert.equal((await buy(2)).status, 409);
    });
});
