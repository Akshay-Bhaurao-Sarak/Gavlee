(() => {
    const products = document.querySelectorAll("[data-product-id][data-stock]");
    let loading = false;

    async function update() {
        if (loading || document.hidden || !products.length) return;
        loading = true;
        try {
            const ids = [...new Set(Array.from(products, p => p.dataset.productId))];
            const response = await fetch("/api/products/stock?ids=" + ids.join(","), { cache: "no-store", signal: AbortSignal.timeout(8000) });
            if (!response.ok) return;
            const levels = await response.json();
            let changed = false;
            for (const product of products) {
                const stock = levels[product.dataset.productId] ?? 0;
                if (stock === Number(product.dataset.stock)) continue;
                product.dataset.stock = String(stock);
                const badge = product.querySelector(".stock-badge");
                const label = stock === 0 ? "Out of stock" : stock <= Number(badge.dataset.limit) ? "Limited stock available" : "";
                if (badge.textContent !== label) badge.textContent = label;
                changed = true;
            }
            if (changed) document.dispatchEvent(new Event("stockchange"));
        } catch {
            // Retain the last known count while offline. Checkout rechecks MongoDB.
        } finally {
            loading = false;
        }
    }

    window.addEventListener("pageshow", update);
    document.addEventListener("visibilitychange", update);
    setInterval(update, 10000);
})();
