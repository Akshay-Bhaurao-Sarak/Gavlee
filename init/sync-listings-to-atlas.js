const { MongoClient } = require("mongodb");

async function syncListings() {
    const uri = process.env.MONGODB_URI?.trim();
    if (!uri?.startsWith("mongodb+srv://")) {
        throw new Error("Set MONGODB_URI to the Atlas SRV connection string.");
    }

    const atlas = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    const password = atlas.options.credentials?.password;
    if (!password || /^<.*>$/.test(password)) {
        throw new Error("Replace the password placeholder in MONGODB_URI with the Atlas database password.");
    }

    const local = new MongoClient("mongodb://127.0.0.1:27017/gavlee", {
        serverSelectionTimeoutMS: 5000,
    });
    try {
        const listings = await local.db().collection("listings").find().toArray();
        if (!listings.length) throw new Error("No listings found in local gavlee.listings.");

        const target = atlas.db("gavlee").collection("listings");
        // Preserve local IDs and insert only products that are missing from Atlas.
        const result = await target.bulkWrite(listings.map(({ _id, ...fields }) => ({
            updateOne: {
                filter: { _id },
                update: { $setOnInsert: fields },
                upsert: true,
            },
        })));
        // Count matching IDs because some listings may already exist in Atlas.
        const synced = await target.countDocuments({ _id: { $in: listings.map(listing => listing._id) } });
        if (synced !== listings.length) throw new Error("Atlas verification did not find every local listing ID.");
        console.log(`Verified ${synced} local listings in Atlas (${result.upsertedCount} inserted).`);
    } finally {
        await Promise.allSettled([local.close(), atlas.close()]);
    }
}

syncListings().catch(error => {
    console.error("Listing sync failed:", error.message);
    process.exitCode = 1;
});
