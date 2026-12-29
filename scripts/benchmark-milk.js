// A fresh worker process replaces one killed after its first committed delivery.
const { fork } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const mongoose = require("mongoose");
const Account = require("../models/account");
const Listing = require("../models/listing");
const Order = require("../models/order");
const { runMorning } = require("../jobs/milk");

const port = Number(process.env.GAVLEE_TEST_PORT || 27017);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const uri = "mongodb://127.0.0.1:" + port + "/?directConnection=true";
const count = 10000;
async function main() {
    const dbName = process.send ? process.argv[2] : "milk_bench_" + randomUUID();
    assert.match(dbName, /^milk_bench_[a-f0-9-]{36}$/);
    await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 5000 });
    try {
        if (process.send) {
            if (process.argv[3] === "interrupt") {
                // Stop immediately after the transaction, before any cache refresh.
                require("../utils/catalog").stockChanged = () => process.exit(42);
            }
            await runMorning(new Date("2030-01-01T05:15:00+05:30"));
            return;
        }
        const topology = await mongoose.connection.db.admin().command({ hello: 1 });
        assert.ok(topology.setName, "A replica set is required");
        const product = await Listing.create({ title: "COW MILK", price: "80", stock: count });
        await Promise.all([Account.init(), Order.init()]);
        for (let start = 0; start < count; start += 500) {
            await Account.collection.insertMany(
                Array.from({ length: 500 }, (_, i) => ({
                    name: "Customer",
                    email: i + start + "@example.invalid",
                    passwordHash: "test",
                    addresses: [{ area: "Pune", address: "Home" }],
                    balancePaise: 7720,
                    __v: 0,
                    milk: {
                        frequency: "Daily",
                        start: "2030-01-01",
                        litres: 1,
                        automatic: true,
                        product: product._id,
                        ratePaise: 7720,
                    },
                })),
            );
        }
        async function worker(mode, expected) {
            const child = fork(__filename, [dbName, mode]);
            const [exit] = await once(child, "exit");
            assert.equal(exit, expected);
        }
        const start = performance.now();
        await worker("interrupt", 42);
        assert.equal(await Order.countDocuments(), 1);
        await worker("resume", 0);
        await worker("retry", 0);
        const placed = await Order.countDocuments({ milkDay: "2030-01-01", status: "placed" });
        const debited = await Account.countDocuments({ balancePaise: 0, "milkRun.status": "placed" });
        const stock = (await Listing.findById(product._id)).stock;
        console.log(
            JSON.stringify({ placed, debited, stock, elapsedSeconds: (performance.now() - start) / 1000 }),
        );
        assert.deepEqual([placed, debited, stock], [count, count, 0]);
    } finally {
        if (!process.send && mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    }
}
main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
