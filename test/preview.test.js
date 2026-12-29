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
    const originalPhoto = process.env.INVENTOR_PHOTO_BASE64;
    t.after(() => {
        if (originalPhoto === undefined) delete process.env.INVENTOR_PHOTO_BASE64;
        else process.env.INVENTOR_PHOTO_BASE64 = originalPhoto;
    });
    delete process.env.INVENTOR_PHOTO_BASE64;
    const localPhoto = require("node:path").join(__dirname, "../private-portrait/display.jpg");
    if (!originalPhoto?.trim() && require("node:fs").existsSync(localPhoto)) {
        assert.ok((await visit("/inventor")).includes("data:image/jpeg;base64,"));
    }
    process.env.INVENTOR_PHOTO_BASE64 = "invalid";
    assert.match(await visit("/inventor"), />AS<\/span>/);
    process.env.INVENTOR_PHOTO_BASE64 = "/9j/2Q==";
    assert.ok((await visit("/inventor")).includes("data:image/jpeg;base64,/9j/2Q=="));
    for (const path of ["/images/inventor.png", "/private-portrait/original.png", "/private-portrait/display.jpg"]) {
        assert.match(await visit(path, null, 503), /Preview only/);
    }
    const browser = { origin: "null", "sec-fetch-site": "same-origin" };
    const login = await visit("/account/login?role=staff");
    assert.match(login, /type="password"[^>]*disabled/);
    assert.doesNotMatch(login, /demo-auth.js|name="password"|name="email"|id="verify"/);
    await visit("/account/login", { role: "staff" }, 403, { ...browser, "sec-fetch-site": "cross-site" });
    await visit("/account/login", { role: "staff" }, 403, { origin: "https://other.invalid" });
    const signup = await visit("/account/signup");
    assert.match(signup, /Full name[\s\S]*type="email"[\s\S]*type="password"[\s\S]*Service address/);
    assert.doesNotMatch(login + signup, /demo/i);
    await visit("/account/login", { role: "customer" }, 303, browser);
    assert.match(await visit("/home"), /<strong>Akshay<\/strong>/);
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
        assert.match(navbar, /<form class="demo-login"[^]*?<\/form>[^]*?<details id="accountMenu"[^]*?account-identity[^]*?profile.png/);
        assert.ok(navbar.includes('value="' + role + '" checked'));
        assert.doesNotMatch(page, /demo-bar|aria-label="[^"]*demo/i);
        const markup = page.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
        assert.doesNotMatch(markup, />[^<]*\bdemo\b[^<]*</i);
    }
    const managerNav = managerHome.match(/<div class="navbar-nav">([^]*?)<\/div>/)[1];
    assert.deepEqual([...managerNav.matchAll(/href="([^"]+)"/g)].map(match => match[1]),
        ["/home", "/listings", "/listings/new",
         "/account/staff?view=milk", "/account/staff?view=inventory", "/account/staff?view=payments", "/account/staff?view=support", "/inventor"]);
    assert.doesNotMatch(managerHome, /Find your favourites|Shared demo|Use sample details only/);
    assert.match(await visit("/listings"), /demo-roles[^]*Staff &amp; Roles/);
    assert.match(await visit("/account/staff"), /Store Dashboard/);
    for (const section of ["profile","staff","shifts","payroll","settings","activity"]) {
        assert.match(await visit("/manage/"+section), /Offline preview/);
    }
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
    assert.match(cart, /class="confirmed-address">[^]*42 Lake Street, Wakad, Pune/);
    assert.doesNotMatch(cart, /Use another address/);
    await visit("/account/logout", {}, 303);
    await visit("/account/login", profile, 303);
    assert.match(await visit("/cart"), /42 Lake Street, Wakad, Pune/);

});
