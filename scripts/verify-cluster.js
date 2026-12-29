// Two independent Node processes, with separate caches and checkout queues.
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { MongoClient } = require("mongodb");
const { setTimeout: wait } = require("node:timers/promises");
const mongoose = require("mongoose");
const port = Number(process.env.GAVLEE_TEST_PORT || 27017);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const dbName = process.send ? process.argv[2] : "cluster_test_" + randomUUID();
assert.match(dbName, /^cluster_test_[0-9a-f-]{36}$/);
const uri = "mongodb://127.0.0.1:" + port + "/?directConnection=true";
async function worker() {
    process.env.AUTH_MODE = "live";
    process.env.MONGODB_URI = uri;
    require("../database-config").databaseName = dbName;
    const server = require("../app").listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port;
    const response = await fetch(url + "/listings");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Next products/);
    const stop = require("../jobs/catalogWatch").watchCatalog();
    process.once("disconnect", async () => {
        server.close();
        await stop();
        await mongoose.disconnect();
    });
    process.send(url);
}
async function exercise() {
    const children = [];
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    const db = client.db(dbName);
    const products = db.collection("listings");
    let created = false;
    try {
        assert.ok((await db.admin().command({ hello: 1 })).setName, "Start a local replica set");
        await db.createCollection("listings");
        created = true;
        const result = await products.insertMany(
            Array.from({ length: 50 }, (_, i) => ({
                title: "Milk " + i,
                stock: 10,
                __v: 0,
                storePickup: true,
                price: "40",
                batches: [],
            })),
        );
        const servers = await Promise.all(
            [0, 1].map(async () => {
                const child = fork(__filename, [dbName]);
                children.push(child);
                const [url] = await once(child, "message", { signal: AbortSignal.timeout(20000) });
                return url;
            }),
        );
        const id = String(result.insertedIds[0]);
        async function buy(i, key) {
            const res = await fetch(servers[i % 2] + "/orders", {
                method: "POST",
                headers: { "Content-Type": "application/json", "Idempotency-Key": key },
                body: JSON.stringify({
                    paymentMethod: "pay-at-store",
                    items: [{ id, quantity: 1, fulfillment: "pickup" }],
                }),
            });
            return { status: res.status, ...(await res.json()) };
        }
        const key = randomUUID();
        const clicks = await Promise.all(Array.from({ length: 5 }, (_, i) => buy(i, key)));
        assert.equal(clicks.filter((r) => r.status === 201).length, 1);
        assert.equal(new Set(clicks.map((r) => r.reference)).size, 1);
        const burst = await Promise.all(Array.from({ length: 99 }, (_, i) => buy(i, randomUUID())));
        assert.equal(burst.filter((r) => r.status === 201).length, 9);
        assert.equal(burst.filter((r) => r.status === 409).length, 90);
        assert.equal(await db.collection("orders").countDocuments(), 10);
        assert.equal((await products.findOne({ _id: result.insertedIds[0] })).stock, 0);
        await products.updateOne({ _id: result.insertedIds[0] }, { $inc: { stock: 2, __v: 1 } });
        for (const url of servers) {
            for (let i = 0; i < 100; i++) {
                const levels = await (await fetch(url + "/api/products/stock?ids=" + id)).json();
                if (levels[id] === 2) break;
                assert.ok(i < 99, "Stale inventory");
                await wait(50);
            }
        }
        console.log(
            "Two servers: 5 same-key requests created one order, 10 total sales, 90 stock conflicts. Both observed the restock.",
        );
    } finally {
        for (const child of children) if (child.connected) child.disconnect();
        if (created) await db.dropDatabase();
        await client.close();
    }
}
(process.send ? worker() : exercise()).catch((err) => {
    console.error(err);
    process.exitCode = 1;
    if (process.send) process.exit(1);
});
