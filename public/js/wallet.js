(() => {
    const form = document.querySelector("#walletForm");
    const button = form.querySelector("button");
    const status = form.querySelector("[role=status]");
    function show(message) {
        status.hidden = false;
        status.textContent = message;
        button.disabled = false;
    }
    async function post(step, data) {
        const response = await fetch("/account/wallet/" + step, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || "Checkout unavailable. Please try again later.");
        return result;
    }
    if (!window.Razorpay) {
        show("Razorpay could not load. Refresh to try again.");
        button.disabled = true;
        return;
    }
    button.disabled = false;
    form.onsubmit = async event => {
        event.preventDefault();
        button.disabled = true;
        status.hidden = true;
        try {
            const order = await post("create", { amount: form.elements.amount.value });
            const method = form.elements.kind.value.toLowerCase();
            const checkout = new window.Razorpay({
                ...order, name: "Gavlee", description: "Wallet top-up", theme: { color: "#226343" },
                config: { display: {
                    blocks: {
                        upi: { name: "UPI", instruments: [{ method: "upi" }] },
                        card: { name: "Card", instruments: [{ method: "card" }] },
                    },
                    sequence: method === "upi" ? ["block.upi", "block.card"] : ["block.card", "block.upi"],
                    preferences: { show_default_blocks: false },
                } },
                modal: { ondismiss: () => show("Checkout closed. If you paid, check your balance before retrying.") },
                handler: async payment => {
                    try {
                        await post("verify", payment);
                        window.location.reload();
                    } catch {
                        show("Payment unconfirmed. Keep ID " + payment.razorpay_payment_id + " and check your balance before retrying.");
                    }
                },
            });
            checkout.on?.("payment.failed", () => {
                status.hidden = false;
                status.textContent = "Payment failed. Your balance has not been updated.";
            });
            checkout.open();
        } catch (error) { show(error.message); }
    };
})();
