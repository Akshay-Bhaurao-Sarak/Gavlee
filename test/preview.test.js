const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");

test("Offline demo handles role switching without database access or writes", async t => {
    process.env.AUTH_MODE = "demo";
    t.mock.method(require("../database-config"), "databaseUri", () => { throw new Error("offline"); });
    const server = require("../app").listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    let cookie = "";
    async function visit(path, body, status = 200) {
        const response = await fetch("http://127.0.0.1:" + server.address().port + path, {
            method: body ? "POST" : "GET", headers: { cookie },
            body: body && new URLSearchParams(body), redirect: "manual",
        });
        const html = await response.text();
        assert.equal(response.status, status, path + html.slice(0, 200));
        cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
        return html;
    }
    assert.match(await visit("/"), /Store Manager/);
    assert.match(await visit("/account/signup"), /Sign-up is paused/);
    await visit("/account/login", { role: "customer" }, 303);
    assert.match(await visit("/home"), /Demo Customer/);
    assert.match(await visit("/listings"), /Add to cart/);
    await visit("/cart");
    await visit("/account/staff", null, 403);
    await visit("/account/login", { role: "staff" }, 303);
    assert.match(await visit("/account/staff"), /Store Dashboard/);
    assert.match(await visit("/listings"), /Edit Product/);
    await visit("/listings/new");
    await visit("/listings/000000000000000000000001/edit");
    await visit("/listings", {}, 503);
    await visit("/account/logout", {}, 303);
    await visit("/account/staff", null, 403);
});
