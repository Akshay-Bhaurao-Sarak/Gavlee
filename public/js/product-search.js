(() => {
    const search = document.querySelector(".product-search");
    const panel = search.querySelector("#searchPanel");
    const input = search.querySelector("input");
    const list = panel.querySelector("[role=listbox]");
    const status = panel.querySelector("small");
    let active = -1;
    let request;

    function close() {
        panel.hidden = true;
        request?.abort();
        request = null;
        list.replaceChildren();
        status.textContent = "";
        active = -1;
        input.removeAttribute("aria-activedescendant");
        input.setAttribute("aria-expanded", "false");
    }
    input.addEventListener("focus", suggest);
    input.addEventListener("click", () => {
        if (panel.hidden && !request) suggest();
    });
    document.addEventListener("click", event => { if (!search.contains(event.target)) close(); });
    search.addEventListener("focusout", event => {
        if (event.relatedTarget && !search.contains(event.relatedTarget)) close();
    });
    async function suggest() {
        close();
        const q = input.value.trim();
        if (!q) return;
        request = new AbortController();
        const { signal } = request;
        try {
            const response = await fetch("/api/products/suggest?q=" + encodeURIComponent(q), { signal });
            if (!response.ok) throw new Error();
            const matches = await response.json();
            if (signal.aborted) return;
            panel.hidden = false;
            if (!matches.length) status.textContent = "No matching products";
            for (const item of matches) {
                const link = document.createElement("a");
                link.href = "/listings/" + encodeURIComponent(item.id);
                link.id = "match-" + item.id;
                link.setAttribute("role", "option");
                link.tabIndex = -1;
                link.textContent = item.name;
                const price = document.createElement("span");
                price.textContent = item.price ? "₹" + item.price : "";
                link.append(price);
                list.append(link);
            }
            input.setAttribute("aria-expanded", String(matches.length > 0));
        } catch {
            if (!signal.aborted) {
                panel.hidden = false;
                status.textContent = "Search unavailable. Try again.";
            }
        }
    }
    input.addEventListener("input", suggest);
    input.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            close();
            return;
        }
        const options = list.children;
        if (!options.length) return;
        if (event.key === "Enter") options[Math.max(active, 0)].click();
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        active = active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length;
        options[active].scrollIntoView({ block: "nearest" });
        for (const item of options) item.setAttribute("aria-selected", String(item === options[active]));
        input.setAttribute("aria-activedescendant", options[active].id);
    });
})();
