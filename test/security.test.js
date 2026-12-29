const test = require("node:test");
process.env.AUTH_MODE = "live";
const assert = require("node:assert/strict");
const { once } = require("node:events");
const app = require("../app");

test("Health responses have security headers and repeated auth requests are limited", async t => {
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const base = "http://127.0.0.1:" + server.address().port;
    const health = await fetch(base + "/health");
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.equal(health.headers.has("x-powered-by"), false);
    const saved = process.env.METRICS_TOKEN;
    t.after(() => {
        if (saved === undefined) delete process.env.METRICS_TOKEN;
        else process.env.METRICS_TOKEN = saved;
    });
    delete process.env.METRICS_TOKEN;
    assert.equal((await fetch(base + "/metrics")).status, 404);
    process.env.METRICS_TOKEN = "x".repeat(32);
    assert.equal((await fetch(base + "/metrics")).status, 403);
    const metrics = await fetch(base + "/metrics", { headers: { Authorization: "Bearer " + process.env.METRICS_TOKEN } });
    assert.match(await metrics.text(), /gavlee_http_duration_seconds_count\{group="other"\} 1/);
    // Malformed JSON stops at the parser without opening a database connection.
    for (let i = 0; i < 16; i++) {
        const response = await fetch(base + "/account/login", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
        });
        assert.equal(response.status, i < 15 ? 400 : 429);
        await response.text();
    }
});

test("Product forms accept flavour pricing without a base price and reject nested operators", () => {
    const { product } = require("../utils/validation");
    const validate = listing => {
        let status;
        const res = { status(code) { status = code; return this; }, json() {} };
        product({ body: { listing } }, res, () => { status = 200; });
        return status;
    };
    assert.equal(validate({ title: "Milk", hasFlavours: "true",
        flavourOptions: [{ name: "Rose", price: "50" }] }), 200);
    assert.equal(validate({ title: "Milk", price: { $gt: 0 } }), 400);
    assert.equal(validate({ title: "Milk", price: "-5" }), 400);
});
