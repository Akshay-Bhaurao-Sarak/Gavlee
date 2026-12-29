const Listing = require("../models/listing");
const { MinHeap, ProductTrie, LRUCache } = require("./structures");

const pages = new LRUCache();
let trie = new ProductTrie();
let expiry = new MinHeap();
const expired = new Map();
let low = new MinHeap();
let lots = new Map();
let generation = 0;
const pending = new Map();
const day = 86400000;

function available(product, now = Date.now()) {
    return (product.stock || 0) - (product.batches || []).reduce((sum, batch) =>
        sum + (batch.expiresAt <= now ? batch.units : 0), 0);
}

function indexStock(product, id) {
    for (const lot of lots.get(id) || []) {
        expiry.remove(lot);
        expired.delete(lot);
    }
    lots.delete(id);
    low.remove(id);
    if (!product) return;
    const title = product.title;
    const now = Date.now();
    const ids = [];
    for (const batch of product.batches || []) {
        if (!batch.units) continue;
        const key = Number(batch.expiresAt);
        const batchId = String(batch._id);
        const entry = { id: batchId, product: id, title, code: batch.code, key, units: batch.units };
        if (key <= now) expired.set(batchId, entry);
        else expiry.push(entry);
        ids.push(batchId);
    }
    if (ids.length) lots.set(id, ids);
    low.push({ id, title, key: available(product, now) });
}

function invalidate(id) {
    generation++;
    pages.delete("all");
    pages.delete(String(id));
}

// A slow database read must not overwrite an invalidation that arrived in flight.
async function cached(key, load) {
    const hit = pages.get(key);
    if (hit) return hit;
    const version = generation;
    const value = await load();
    if (value && generation === version) pages.put(key, value);
    return value;
}

let rebuilding;
async function rebuild() {
    generation++;
    if (rebuilding) return rebuilding;
    rebuilding = (async () => {
        let products, version;
        do {
            version = generation;
            products = await Listing.find().select("title price stock batches hidden").sort({ _id: 1 }).lean();
        } while (generation !== version);
        trie = new ProductTrie();
        expiry = new MinHeap();
        expired.clear();
        pending.clear();
        low = new MinHeap();
        lots = new Map();
        pages.entries.clear();
        for (const product of products) {
            if (!product.hidden) trie.insert(product);
            indexStock(product, String(product._id));
        }
    })();
    try { await rebuilding; } finally { rebuilding = null; }
}

async function stockChanged(id) {
    id = String(id);
    invalidate(id);
    const token = Symbol();
    pending.set(id, token);
    try {
        const product = await Listing.findById(id).select("title stock batches").lean();
        if (pending.get(id) === token) indexStock(product, id);
    } catch (error) {
        console.error("Inventory alert refresh failed", error.name);
    } finally {
        if (pending.get(id) === token) pending.delete(id);
    }
}

function expireBatches(now) {
    // Expiry can change sellable stock even without a database write.
    while (expiry.peek()?.key <= now) {
        const lot = expiry.pop();
        expired.set(lot.id, lot);
        const entry = low.get(lot.product);
        low.push({ ...entry, key: entry.key - lot.units });
    }
}

function stockLevels(ids) {
    expireBatches(Date.now());
    if (ids) return Object.fromEntries(ids.map(id => [id, Math.max(0, Math.floor(low.get(id)?.key ?? 0))]));
    return Object.fromEntries(low.heap.map(({ id, key }) => [id, Math.max(0, Math.floor(key))]));
}

function alerts(now = Date.now()) {
    expireBatches(now);
    const urgent = [...expired.values(), ...expiry.through(now + 2 * day)];
    return {
        urgent: urgent.sort((a, b) => a.key - b.key),
        low: low.through(5).sort((a, b) => a.key - b.key),
    };
}

module.exports = { stockLevels, rebuild, stockChanged, cached, available, alerts, search: prefix => trie.searchPrefix(prefix) };
