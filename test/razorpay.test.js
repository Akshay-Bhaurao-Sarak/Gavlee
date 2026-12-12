const test = require("node:test");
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
    const original = global.fetch;
    t.mock.method(global, "fetch", (url, options) => {
        if (url.startsWith(base + "/")) return original(url, options);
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
});
