const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

test("Wallet offers both Razorpay methods with the selected option first", async () => {
    const script = readFileSync(require.resolve("../public/js/wallet.js"), "utf8");
    for (const choice of ["UPI", "Card"]) {
        let display;
        const form = {
            elements: { kind: { value: choice }, amount: { value: "50" } },
            querySelector: () => ({}),
        };
        runInNewContext(script, {
            document: { querySelector: () => form },
            fetch: async () => Response.json({ order_id: "order_test", amount: 5000, currency: "INR" }),
            window: { Razorpay: function (options) {
                this.open = () => { display = options.config.display; };
            } },
        });
        await form.onsubmit({ preventDefault() {} });
        const methods = Array.from(display.sequence, key => display.blocks[key.slice(6)].instruments[0].method);
        assert.deepEqual(methods, choice === "UPI" ? ["upi", "card"] : ["card", "upi"]);
    }
});
