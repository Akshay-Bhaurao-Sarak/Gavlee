const Listing = require("../models/listing");
const catalog = require("../utils/catalog");

// Each server keeps its own search trie and stock heaps. A stream gap requires
// a complete snapshot, including updates made while the server was offline.
function watchCatalog() {
    let stopped = false,
        stream,
        timer;
    async function run() {
        try {
            const { operationTime } = await Listing.db.db.command({ ping: 1 });
            stream = Listing.collection.watch([], { startAtOperationTime: operationTime });
            await catalog.rebuild();
            for await (const event of stream) {
                if (stopped) break;
                const fields = Object.keys(event.updateDescription?.updatedFields || {});
                const stockOnly =
                    event.operationType === "update" &&
                    !event.updateDescription.removedFields.length &&
                    fields.every((name) =>
                        ["stock", "batches", "__v", "stockHolds", "discarded"].includes(name.split(".")[0]),
                    );
                if (stockOnly) await catalog.stockChanged(event.documentKey._id);
                else await catalog.rebuild();
            }
        } catch (error) {
            if (!stopped) console.error("Catalog stream interrupted", error.name);
        } finally {
            await stream?.close().catch(() => {});
            if (!stopped) timer = setTimeout(run, 5000);
        }
    }
    void run();
    return async () => {
        stopped = true;
        clearTimeout(timer);
        await stream?.close();
    };
}
module.exports = { watchCatalog };
