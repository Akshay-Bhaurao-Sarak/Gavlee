(() => {
    const board = document.getElementById("inventory-board");
    const url = new URL(location.href);
    url.searchParams.set("partial", "stock");
    let busy = false;
    async function refresh() {
        if (busy || document.hidden) return;
        busy = true;
        try {
            const response = await fetch(url, { cache: "no-store", redirect: "error" });
            if (!response.ok) return;
            const template = document.createElement("template");
            template.innerHTML = await response.text();
            const fresh = template.content.querySelector(".stock-content");
            const current = board.querySelector(".stock-content");
            if (!fresh || current.isEqualNode(fresh) || board.contains(document.activeElement)) return;
            const { scrollTop, scrollLeft } = current.querySelector(".stock-table");
            const nextTable = fresh.querySelector(".stock-table");
            current.replaceWith(fresh);
            nextTable.scrollTop = scrollTop;
            nextTable.scrollLeft = scrollLeft;
        } catch { /* Retain the previous inventory when offline. */ }
        finally { busy = false; }
    }
    setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
})();
