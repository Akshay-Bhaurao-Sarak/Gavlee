(() => {
    const list = document.getElementById("ticket-list");
    let pending = false;
    async function refresh() {
        if (pending || document.hidden || list.contains(document.activeElement)) return;
        pending = true;
        try {
            const response = await fetch("/account/staff?view=support", { redirect: "error", cache: "no-store" });
            if (!response.ok) return;
            const html = await response.text();
            const updated = new DOMParser().parseFromString(html, "text/html").getElementById("ticket-list");
            if (updated && !list.contains(document.activeElement) && updated.innerHTML !== list.innerHTML)
                list.replaceChildren(...updated.childNodes);
        } catch { /* Keep the last successful list during a connection interruption. */ }
        finally { pending = false; }
    }
    setInterval(refresh, 20000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
})();
