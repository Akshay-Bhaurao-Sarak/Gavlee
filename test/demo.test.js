const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");

test("Demo login, role switching and isolated catalog", async t => {
    delete process.env.AUTH_MODE;
    process.env.MONGODB_URI = "mongodb://127.0.0.1:" + (process.env.GAVLEE_TEST_PORT || 27017);
    const database = "gavlee_test_" + randomUUID();
    require("../database-config").databaseName = database;
    const server = require("../app").listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.close();
        if (mongoose.connection.name === database + "_demo") await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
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
        assert.equal(response.status, status, path + html.slice(0, 350));
        if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
        return html;
    }
    const intro = await visit("/");
    assert.match(intro, /class="role-toggle"[\s\S]*<img src="\/logo.png"[\s\S]*>Click to Start</);
    assert.doesNotMatch(intro, /Sign Up|Log In|demo-bar/);
    for (const role of ["customer", "staff"]) {
        const path = "/account/login?role=" + role;
        assert.ok(intro.includes('name="role" value="' + role + '"'));
        const page = await visit(path);
        assert.match(page, /<h1>Login<\/h1>/);
        assert.doesNotMatch(page, /Change profile|Customer Login|Store Manager Login/);
        assert.ok(page.includes('name="role" value="' + role + '"'));
        assert.match(page, />Log In</);
    }
    const browser = { origin: "null", "sec-fetch-site": "same-origin" };
    const login = await visit("/account/login?role=staff");
    assert.match(login, /type="password"[^>]*disabled/);
    assert.doesNotMatch(login, /demo-auth.js|name="password"|name="email"|id="verify"/);
    await visit("/account/login", { role: "staff" }, 403, { ...browser, "sec-fetch-site": "cross-site" });
    await visit("/account/login", { role: "staff" }, 403, { origin: "https://other.invalid" });
    assert.match(await visit("/account/signup"), /Service address/);
    assert.match(await visit("/account/login"), /type="email"[\s\S]*type="password"/);
    assert.equal(mongoose.connection.name, database + "_demo");
    await visit("/account/signup", {}, 400);
    await visit("/account/login", { role: "admin" }, 400);
    await visit("/account/login", {}, 303);
    assert.match(cookie, /^gavleeDemoSession=/);
    const customer = await visit("/listings");
    assert.match(customer, /Add to cart/);
    assert.doesNotMatch(customer, /Edit Product|Add Products/);
    const path = "/listings/" + (await require("../models/listing").findOne()).id;
    assert.match(await visit(path), /Add to cart/);
    await visit(path + "/edit", null, 403);
    assert.doesNotMatch(await visit("/cart"), /value="online"/);
    await visit("/orders", { paymentMethod: "online" }, 403);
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
    await visit("/account/staff");
    const staff = await visit("/listings");
    assert.match(staff, /edit-product">Edit Product/);
    assert.doesNotMatch(staff, /Add to cart|href="\/cart"/);
    assert.doesNotMatch(await visit("/home"), /FIND YOUR FAVOURITE/);
    await visit(path + "/edit");
    await visit("/account/login", { role: "customer" }, 303, browser);
    assert.match(await visit("/cart"), /PCMC, Pune/);
    await visit("/account/staff", null, 403);
    assert.equal(await require("../models/account").countDocuments(), 2);
    await visit("/account/logout", {}, 303);
    await visit("/account/orders", null, 302);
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

test("The intro waits for playback and preserves the profile on completion or video error", async () => {
    const source = require("node:fs").readFileSync(require.resolve("../views/listings/intro.ejs"), "utf8");
    const script = source.match(/<script>([\s\S]+?)<\/script>/)[1];
    for (const role of ["customer", "staff"]) {
        for (const outcome of ["ended", "error"]) {
            const events = {};
            let played = false, redirected;
            const form = {
                elements: { role: { value: role } },
                addEventListener(name, handler) { events[name] = handler; },
            };
            const video = {
                addEventListener: form.addEventListener,
                async play() { played = true; },
            };
            const elements = {
                "gavlee-intro": video, "intro-frame": { hidden: true },
                "intro-start": form,
            };
            require("node:vm").runInNewContext(script, {
                document: { getElementById: id => elements[id] },
                window: { matchMedia: () => ({ matches: true }), location: { replace(url) { redirected = url; } } },
            });
            assert.equal(played, false);
            events.submit({ preventDefault() {} });
            assert.ok(played);
            await events.playing();
            assert.equal(redirected, undefined);
            await events[outcome]();
            assert.equal(redirected, "/account/login?role=" + role);
        }
    }
});
