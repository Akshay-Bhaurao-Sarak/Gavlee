// Run only against a mongod child created here. No existing database is stopped.
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoClient } = require("mongodb");
const net = require("node:net");

async function main() {
    const probe = net.createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const dir = await mkdtemp(join(tmpdir(), "gavlee-outage-"));
    const dbName = "outage_" + randomUUID();
    const uri = "mongodb://127.0.0.1:" + port + "/?directConnection=true&heartbeatFrequencyMS=500";
    let child, server;
    async function start(stock) {
        child = spawn(
            "mongod",
            [
                "--dbpath",
                dir,
                "--port",
                String(port),
                "--bind_ip",
                "127.0.0.1",
                "--logpath",
                join(dir, "mongod.log"),
                "--logappend",
            ],
            { stdio: "ignore" },
        );
        await once(child, "spawn");
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 12000 });
        try {
            const db = client.db(dbName);
            const info = await db.admin().command({ getCmdLineOpts: 1 });
            assert.equal(info.parsed.storage.dbPath, dir);
            await db
                .collection("listings")
                .updateOne({ title: "Milk" }, { $set: { price: "40", stock } }, { upsert: true });
        } finally {
            await client.close();
        }
    }
    async function stop() {
        if (child?.pid && child.exitCode === null && child.signalCode === null) {
            const exit = once(child, "exit");
            child.kill("SIGTERM");
            await exit;
        }
    }
    try {
        await start(4);
        process.env.AUTH_MODE = "live";
        process.env.MONGODB_URI = uri;
        require("../database-config").databaseName = dbName;
        server = require("../app").listen(0, "127.0.0.1");
        await once(server, "listening");
        const base = "http://127.0.0.1:" + server.address().port;
        const read = () => fetch(base + "/api/products/stock", { signal: AbortSignal.timeout(8000) });
        assert.deepEqual(Object.values(await (await read()).json()), [4]);
        await stop();
        for (let i = 0; i < 50 && mongoose.connection.readyState === 1; i++) await wait(100);
        assert.equal((await read()).status, 503);
        assert.equal((await fetch(base + "/health")).status, 503);
        await start(9);
        for (let i = 0; i < 100; i++) {
            await wait(100);
            if (mongoose.connection.readyState !== 1) continue;
            if (Object.values(await (await read()).json())[0] === 9) {
                console.log(
                    "Database restart: 4 initial units, HTTP 503 offline, 9 fresh units after reconnection.",
                );
                return;
            }
        }
        assert.fail("Stock did not refresh after database restart");
    } finally {
        server?.close();
        await mongoose.disconnect();
        await stop();
        await rm(dir, { recursive: true, force: true });
    }
}
main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
