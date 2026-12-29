// Loopback only. Uses a fresh local database for every benchmark.
const http = require("node:http");
const net = require("node:net");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { MongoClient } = require("mongodb");
const mongoose = require("mongoose");
const port = Number(process.env.GAVLEE_TEST_PORT || 27017);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const database = "gavlee_bench_" + randomUUID();
process.env.AUTH_MODE = "live";
process.env.MONGODB_URI = "mongodb://127.0.0.1:" + port + "/?directConnection=true";
require("../database-config").databaseName = database;
const app = require("../app");

async function measure(count, concurrency, operation) {
    let index = 0;
    const elapsed = [],
        statuses = {};
    const start = performance.now();
    await Promise.all(
        Array.from({ length: concurrency }, async () => {
            while (index < count) {
                const before = performance.now();
                const status = await operation(index++);
                elapsed.push(performance.now() - before);
                statuses[status] = (statuses[status] || 0) + 1;
            }
        }),
    );
    elapsed.sort((a, b) => a - b);
    const percentile = (n) => Number(elapsed[Math.ceil(count * n) - 1].toFixed(2));
    return {
        count,
        concurrency,
        statuses,
        p50ms: percentile(0.5),
        p95ms: percentile(0.95),
        p99ms: percentile(0.99),
        requestsPerSecond: Math.round((count * 1000) / (performance.now() - start)),
    };
}

async function run() {
    const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    const db = client.db(database);
    const listings = db.collection("listings");
    const sockets = [];
    let server,
        created = false;
    try {
        await db.createCollection("listings");
        created = true;
        const size = 100000;
        for (let i = 0; i < size; i += 1000) {
            await listings.insertMany(
                Array.from({ length: 1000 }, (_, j) => ({
                    title: "Milk " + (i + j),
                    price: "40",
                    stock: 10,
                    batches: [],
                    storePickup: true,
                    __v: 0,
                })),
            );
        }
        const product = await listings.findOne({ title: "Milk 0" });
        server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const url = "http://127.0.0.1:" + server.address().port;
        const warm = await fetch(url + "/account/login");
        assert.equal(warm.status, 200);
        await warm.text();
        const search = await measure(2000, 50, async (i) => {
            const q = "Milk " + ((i * 7919) % size);
            const reply = await fetch(url + "/api/products/suggest?q=" + encodeURIComponent(q));
            assert.ok((await reply.json()).some((p) => p.name === q));
            return reply.status;
        });
        const ids = await listings.find({}, { projection: { _id: 1 } }).limit(1000).toArray();
        const productApi = await measure(1000, 50, async (i) => {
            const id = String(ids[i]._id);
            const reply = await fetch(url + "/api/products/" + id);
            assert.equal((await reply.json()).id, id);
            return reply.status;
        });
        const body = JSON.stringify({
            items: [{ id: String(product._id), quantity: 1, fulfillment: "pickup" }],
            paymentMethod: "pay-at-store",
        });
        const concurrency = Number(process.env.CHECKOUT_CONCURRENCY || 100);
        assert.ok(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 1000);
        // Establish connections before starting so TCP listen backlog limits don't confound
        // the checkout test. Timings include the HTTP exchange, not TCP setup.
        let socketError;
        while (sockets.length < concurrency) {
            const accepted = once(server, "connection", { signal: AbortSignal.timeout(3000) });
            const socket = net.connect(server.address().port, "127.0.0.1");
            socket.on("error", (err) => {
                socketError = err;
            });
            sockets.push(socket);
            await Promise.all([accepted, once(socket, "connect")]);
            if (socketError) throw socketError;
        }
        const checkout = await measure(1000, concurrency, async (i) => {
            if (i < sockets.length) {
                return new Promise((resolve, reject) => {
                    const req = http.request(
                        url + "/orders",
                        {
                            createConnection: () => sockets[i],
                            method: "POST",
                            headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
                        },
                        (response) => {
                            response.on("end", () => resolve(response.statusCode));
                            response.on("error", reject);
                            response.resume();
                        },
                    );
                    req.on("error", reject);
                    req.end(body);
                });
            }
            const reply = await fetch(url + "/orders", {
                method: "POST",
                body,
                headers: { "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
            });
            await reply.text();
            return reply.status;
        });
        const remaining = (await listings.findOne({ _id: product._id })).stock;
        const placed = await db.collection("orders").countDocuments({ status: "placed" });
        console.log(
            JSON.stringify(
                {
                    node: process.version,
                    transactions: app.locals.transactions,
                    size,
                    search,
                    productApi,
                    checkout,
                    remaining,
                    placed,
                },
                null,
                2,
            ),
        );
        assert.deepEqual(checkout.statuses, { 201: 10, 409: 990 });
        assert.equal(placed, 10);
        assert.equal(remaining, 0);
        assert.equal(await db.collection("orders").countDocuments(), 10);
    } finally {
        for (const socket of sockets) socket.destroy();
        if (server) {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        }
        await mongoose.disconnect();
        if (created) await db.dropDatabase();
        await client.close();
    }
}
run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
