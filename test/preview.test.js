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
    async function visit(path, body, status = 200, headers = {}) {
        const response = await fetch("http://127.0.0.1:" + server.address().port + path, {
            method: body ? "POST" : "GET", headers: { cookie, ...headers },
            body: body && new URLSearchParams(body), redirect: "manual",
        });
        if (path.startsWith("/account/login?")) {
            assert.equal(response.headers.get("referrer-policy"), "same-origin");
        }
        if (path === "/account/login" && status === 303) assert.equal(response.headers.get("location"), "/home");
        const html = await response.text();
        assert.equal(response.status, status, path + html.slice(0, 200));
        cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
        return html;
    }
    assert.match(await visit("/"), /Store Manager/);
    const browser = { origin: "null", "sec-fetch-site": "same-origin" };
    const login = await visit("/account/login?role=staff");
    assert.match(login, /type="password"[^>]*disabled/);
    assert.doesNotMatch(login, /demo-auth.js|name="password"|name="email"|id="verify"/);
    await visit("/account/login", { role: "staff" }, 403, { ...browser, "sec-fetch-site": "cross-site" });
    await visit("/account/login", { role: "staff" }, 403, { origin: "https://other.invalid" });
    assert.match(await visit("/account/signup"), /Service address/);
    await visit("/account/login", { role: "customer" }, 303, browser);
    assert.match(await visit("/home"), /Demo Customer/);
    assert.match(await visit("/listings"), /Add to cart/);
    await visit("/cart");
    assert.match(await visit("/cart"), /PCMC, Pune/);
    await visit("/account/staff", null, 403);
    const customerHome = await visit("/home");
    assert.match(customerHome, /Find your favourites/);
    await visit("/account/login", { role: "staff" }, 303, browser);
    const managerHome = await visit("/home");
    for (const [page, role] of [[customerHome, "customer"], [managerHome, "staff"]]) {
        const navbar = page.match(/<nav class="navbar[^]*?<\/nav>/)[0];
        assert.match(navbar, /<form class="demo-login"[^]*?<\/form>[^]*?<div class="navbar-actions">\s*<details id="accountMenu"/);
        assert.ok(navbar.includes('value="' + role + '" checked'));
        assert.doesNotMatch(page, /demo-bar/);
    }
    assert.doesNotMatch(managerHome, /Find your favourites|Dashboard|Shared demo|Use sample details only/);
    assert.doesNotMatch(await visit("/listings"), /demo-bar|demo-roles|Dashboard/);
    assert.match(await visit("/account/staff"), /Store Dashboard/);
    assert.match(await visit("/listings"), /Edit Product/);
    await visit("/listings/new");
    await visit("/listings/000000000000000000000001/edit");
    await visit("/listings", {}, 503);
    await visit("/account/logout", {}, 303);
    await visit("/account/staff", null, 403);
    const profile = { role: "customer", visitor: require("node:crypto").randomUUID(),
        name: "Sample", address: "42 Lake Street", location: "Wakad, Pune" };
    await visit("/account/signup", { ...profile, role: "staff" }, 400);
    await visit("/account/signup", profile, 303);
    const cart = await visit("/cart");
    assert.match(cart, /value="home" checked[\s\S]*42 Lake Street, Wakad, Pune/);
    assert.match(cart, /Use another address/);
    await visit("/account/logout", {}, 303);
    await visit("/account/login", profile, 303);
    assert.match(await visit("/cart"), /42 Lake Street, Wakad, Pune/);

});
