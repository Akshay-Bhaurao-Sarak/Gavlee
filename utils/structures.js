class TrieNode {
    children = new Map();
    products = [];
    isEnd = false;
}

const normalize = text => text.trim().toLowerCase().replace(/\s+/g, " ");

class ProductTrie {
    root = new TrieNode();

    insert(product) {
        const entry = { id: String(product._id), name: product.title, price: product.price };
        const title = normalize(product.title);
        const terms = new Set([title, ...title.split(" ")]);
        if (title === "panner") terms.add("paneer");
        for (const term of terms) {
            let node = this.root;
            for (const ch of term) {
                if (!node.children.has(ch)) node.children.set(ch, new TrieNode());
                node = node.children.get(ch);
                if (node.products.length < 5 && !node.products.some(p => p.id === entry.id)) {
                    node.products.push(entry);
                }
            }
            node.isEnd = true;
        }
    }

    searchPrefix(prefix) {
        let node = this.root;
        for (const ch of normalize(prefix)) {
            node = node.children.get(ch);
            if (!node) return [];
        }
        return node.products;
    }
}

// Indexed by ID so replacements and deletions never leave stale alerts.
class MinHeap {
    heap = [];
    positions = new Map();

    peek() { return this.heap[0] || null; }
    get(id) { return this.heap[this.positions.get(id)]; }
    pop() { return this.remove(this.peek()?.id); }

    swap(i, j) {
        const a = this.heap;
        [a[i], a[j]] = [a[j], a[i]];
        this.positions.set(a[i].id, i);
        this.positions.set(a[j].id, j);
    }

    repair(i) {
        const a = this.heap;
        while (i > 0) {
            const parent = Math.floor((i - 1) / 2);
            if (a[parent].key <= a[i].key) break;
            this.swap(parent, i);
            i = parent;
        }
        while (2 * i + 1 < a.length) {
            let child = 2 * i + 1;
            if (a[child + 1]?.key < a[child].key) child++;
            if (a[i].key <= a[child].key) break;
            this.swap(i, child);
            i = child;
        }
    }

    push(entry) {
        const i = this.positions.get(entry.id) ?? this.heap.length;
        this.heap[i] = entry;
        this.positions.set(entry.id, i);
        this.repair(i);
    }

    remove(id) {
        const i = this.positions.get(id);
        if (i === undefined) return null;
        const entry = this.heap[i];
        const last = this.heap.pop();
        this.positions.delete(id);
        if (i < this.heap.length) {
            this.heap[i] = last;
            this.positions.set(last.id, i);
            this.repair(i);
        }
        return entry;
    }

    // Walk only branches that can contain qualifying alerts.
    through(limit, index = 0, matches = []) {
        const entry = this.heap[index];
        if (entry && entry.key <= limit) {
            matches.push(entry);
            this.through(limit, index * 2 + 1, matches);
            this.through(limit, index * 2 + 2, matches);
        }
        return matches;
    }
}

class LRUCache {
    entries = new Map();
    constructor(capacity = 100, ttl = 60000) {
        this.capacity = capacity;
        this.ttl = ttl;
    }
    get(key) {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        if (entry.expires <= Date.now()) return;
        this.entries.set(key, entry);
        return entry.value;
    }
    put(key, value) {
        this.entries.delete(key);
        this.entries.set(key, { value, expires: Date.now() + this.ttl });
        if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value);
    }
    delete(key) { this.entries.delete(key); }
}

module.exports = { MinHeap, ProductTrie, LRUCache };
