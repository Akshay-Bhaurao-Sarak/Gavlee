const test = require("node:test");
const assert = require("node:assert/strict");
const { MinHeap, ProductTrie, LRUCache } = require("../utils/structures");

test("trie returns up to five distinct case-insensitive prefix matches", () => {
    const trie = new ProductTrie();
    for (let i = 0; i < 10; i++) trie.insert({ _id: i, title: "Milk " + i, price: "60" });
    trie.insert({ _id: 11, title: "PANNER", price: "80" });
    assert.deepEqual(trie.searchPrefix(" MiL ").map(p => p.id), ["0","1","2","3","4"]);
    assert.equal(trie.searchPrefix("paneer")[0].name, "PANNER");
    assert.deepEqual(trie.searchPrefix("unknown"), []);
});

test("indexed min heap handles updates, removals and cutoffs", () => {
    const heap = new MinHeap();
    for (const key of [7, 5, 9, 3, 11, 6]) heap.push({ id: key, key });
    heap.push({ id: 5, key: 1 });
    assert.equal(heap.peek().id, 5);
    heap.remove(7);
    heap.push({ id: 5, key: 12 });
    assert.deepEqual(heap.through(6).map(i => i.key).sort(), [3,6]);
    assert.deepEqual(Array.from({ length: 5 }, () => heap.pop().key), [3,6,9,11,12]);
    assert.equal(heap.peek(), null);
});

test("bounded LRU promotes reads without extending the TTL", t => {
    const cache = new LRUCache(2, 100);
    let time = 0;
    t.mock.method(Date, "now", () => time);
    cache.put("a", 1);
    cache.put("b", 2);
    time = 50;
    assert.equal(cache.get("a"), 1);
    cache.put("c", 3);
    assert.equal(cache.get("b"), undefined);
    time = 100;
    assert.equal(cache.get("a"), undefined);
    assert.equal(cache.get("c"), 3);
});

test("reorder estimates exclude expired lots and apply FEFO across consecutive deadlines", () => {
    const { estimate } = require("../utils/planning");
    const now = Date.now();
    const lot = (days, units) => ({ expiresAt: new Date(now + days * 86400000), units });
    const result = estimate({ stock: 12, batches: [lot(2, 2), lot(-1, 3), lot(1, 5)] }, 28, now);
    assert.equal(result.daily, 2);
    assert.equal(result.risk, 3);
    assert.equal(result.reorder, 0);
    assert.equal(estimate({stock: 2, batches: []}, 28, now).reorder, 4);
});
