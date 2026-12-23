(() => {
    const form = document.getElementById("productPurchase");
    const { id, title, image } = form.dataset;
    const select = form.querySelector("select");
    const decrease = form.querySelector(".quantity-decrease");
    const increase = form.querySelector(".quantity-increase");
    const output = form.querySelector("output");
    const add = form.querySelector('[type="submit"]');
    const message = form.querySelector(".detail-message");
    const badge = document.querySelector(".navbar-cart-count");
    const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 });
    let quantity = 1;

    function refresh() {
        const stock = Number(form.dataset.stock);
        const flavour = select?.value || "";
        const price = Number(select?.selectedOptions[0]?.dataset.price ?? form.dataset.price);
        let cart;
        try {
            cart = JSON.parse(localStorage.getItem(document.body.dataset.cartKey) || "[]");
            if (!Array.isArray(cart)) throw new Error();
        } catch {
            add.disabled = decrease.disabled = increase.disabled = true;
            message.textContent = "Your cart could not be opened. Check browser storage and try again.";
            return;
        }

        // Flavours share inventory but have separate cart lines and quantity limits.
        const rows = cart.filter(item => item.id === id);
        const existing = rows.find(item => (item.flavour || "") === flavour);
        const count = items => items.reduce((sum, item) => sum + Number(item.quantity), 0);
        const remaining = Math.min(stock - count(rows), 99 - Number(existing?.quantity || 0));
        quantity = Math.max(0, Math.min(quantity || 1, remaining));
        decrease.disabled = quantity <= 1;
        increase.disabled = quantity >= remaining;
        output.textContent = quantity;
        form.querySelector("#unitPrice").textContent = money.format(price);
        form.querySelector("#selectionTotal").textContent = quantity ? "· " + money.format(price * quantity) : "";
        if (badge) {
            badge.textContent = count(cart);
            badge.hidden = cart.length === 0;
        }

        const full = !existing && cart.length >= 50;
        add.disabled = !quantity || full || !Number.isFinite(price) || price < 0;
        if (!quantity) message.textContent = stock ? "Your cart already has the maximum available quantity." : "Please check back for a restock.";
        else if (full) message.textContent = "Your cart is full. Remove an item before adding another product.";
        else message.textContent = "";
        return { cart, existing, item: { id, title, image, flavour, price, quantity } };
    }

    decrease.addEventListener("click", () => { quantity--; refresh(); });
    increase.addEventListener("click", () => { quantity++; refresh(); });
    select?.addEventListener("change", refresh);
    document.addEventListener("stockchange", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("pageshow", refresh);
    form.addEventListener("submit", event => {
        event.preventDefault();
        const requested = quantity;
        const selection = refresh();
        if (!selection || add.disabled) return;
        if (requested !== quantity) {
            message.textContent = "Your cart changed. Check the new quantity before adding.";
            return;
        }
        const { cart, existing, item } = selection;
        if (existing) Object.assign(existing, item, { quantity: Number(existing.quantity) + quantity });
        else cart.push(item);
        try {
            localStorage.setItem(document.body.dataset.cartKey, JSON.stringify(cart));
        } catch {
            message.textContent = "Could not save your cart. Check browser storage and try again.";
            return;
        }
        add.disabled = true;
        window.location.assign("/listings");
    });
    refresh();
})();
