const fs = require("node:fs/promises");
const { join } = require("node:path");
const { BSON, MongoClient } = require("mongodb");

const database = "gavlee";
const statePath = join(__dirname, "..", ".gavlee-atlas-sync.json");
const bsonOptions = { promoteValues: false };
const serialize = value => BSON.EJSON.stringify(value, { relaxed: false });
const deserialize = value => BSON.EJSON.parse(value, { relaxed: false });

// Local test counts and live stock reservations belong to separate databases.
function syncFields(name, document) {
    if (name !== "listings") return document;
    const { stock, stockHolds, batches, discarded, ...catalog } = document;
    return catalog;
}

async function readState() {
    try {
        return new Map(JSON.parse(await fs.readFile(statePath, "utf8")));
    } catch (error) {
        if (error.code === "ENOENT") return new Map();
        throw error;
    }
}

async function syncDocument(collection, before, after) {
    const desired = after && deserialize(after);
    const previous = before && deserialize(before);
    const id = (desired || previous)._id;
    const existing = await collection.findOne({ _id: id }, bsonOptions);
    const current = existing ? serialize(syncFields(collection.collectionName, existing)) : null;
    if (current === after) return true;

    if (!current && !before) {
        try {
            await collection.insertOne(desired);
            return true;
        } catch (error) {
            if (error.code === 11000) return false;
            throw error;
        }
    }

    // A separate Atlas edit takes priority until the conflict is reviewed.
    if (current !== before || !previous) return false;
    const unchanged = { _id: id, $expr: { $eq: ["$$ROOT", { $literal: existing }] } };
    if (!desired) return (await collection.deleteOne(unchanged)).deletedCount === 1;
    if (collection.collectionName === "listings") {
        for (const field of ["stock", "stockHolds", "batches", "discarded"]) {
            if (Object.hasOwn(existing, field)) desired[field] = existing[field];
        }
    }
    return (await collection.replaceOne(unchanged, desired)).matchedCount === 1;
}

async function syncGavlee() {
    const uri = process.env.MONGODB_URI?.trim();
    if (!uri?.startsWith("mongodb+srv://")) {
        throw new Error("Set MONGODB_URI to the Gavlee Atlas connection string.");
    }
    const local = new MongoClient("mongodb://127.0.0.1:27017/gavlee", { serverSelectionTimeoutMS: 5000 });
    const atlas = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });

    try {
        const source = local.db(database);
        const target = atlas.db(database);
        const previous = await readState();
        const next = new Map(previous);
        const collections = await source.listCollections({ type: "collection" }, { nameOnly: true }).toArray();
        let synced = 0;
        let conflicts = 0;

        // Iterate only the Gavlee namespace and skip MongoDB's internal collections.
        for (const { name } of collections) {
            if (name.startsWith("system.")) continue;
            const remaining = new Set([...previous.keys()].filter(key => JSON.parse(key)[0] === name));
            const destination = target.collection(name);

            async function apply(key, current) {
                const before = previous.get(key) ?? null;
                if (before === current) return;
                if (await syncDocument(destination, before, current)) {
                    if (current === null) next.delete(key);
                    else next.set(key, current);
                    synced += 1;
                } else {
                    conflicts += 1;
                }
            }

            for await (const document of source.collection(name).find({}, bsonOptions)) {
                const key = JSON.stringify([name, serialize(document._id)]);
                remaining.delete(key);
                await apply(key, serialize(syncFields(name, document)));
            }
            // A dropped collection is intentionally skipped because it isn't in the list above.
            for (const key of remaining) await apply(key, null);
        }

        if (synced) {
            const temporary = `${statePath}.${process.pid}.tmp`;
            await fs.writeFile(temporary, JSON.stringify([...next]), { mode: 0o600 });
            await fs.rename(temporary, statePath);
        }
        return { synced, conflicts };
    } finally {
        await Promise.allSettled([local.close(), atlas.close()]);
    }
}

async function runSync() {
    try {
        const { synced, conflicts } = await syncGavlee();
        if (synced || conflicts || require.main === module) {
            console.log(`Gavlee Atlas sync: ${synced} changes applied, ${conflicts} conflicts left untouched.`);
        }
    } catch (error) {
        // Connection errors can include URI details, so log the error type only.
        console.error("Gavlee Atlas sync unavailable:", error.name, error.code || "");
        if (require.main === module) process.exitCode = 1;
    }
}

if (require.main === module) runSync();

module.exports = runSync;
