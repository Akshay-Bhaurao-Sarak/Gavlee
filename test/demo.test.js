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
    async function visit(path, body, status = 200) {
        const response = await fetch("http://127.0.0.1:" + server.address().port + path, {
            method: body ? "POST" : "GET", headers: { cookie },
            body: body && new URLSearchParams(body), redirect: "manual",
        });
        const html = await response.text();
        assert.equal(response.status, status, path + html.slice(0, 350));
        if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
        return html;
    }
    for (const path of ["/", "/home", "/account/login"]) {
        const page = await visit(path);
        assert.match(page, /class="demo-login"/);
        assert.match(page, /Customer[\s\S]*Store Manager[\s\S]*Log In/);
    }
    assert.match(await visit("/account/signup"), /Sign-up is paused/);
    assert.doesNotMatch(await visit("/account/login"), /type="password"/);
    assert.equal(mongoose.connection.name, database + "_demo");
    await visit("/account/signup", {}, 403);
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
    await visit("/account/login", { role: "staff" }, 303);
    await visit("/account/staff");
    const staff = await visit("/listings");
    assert.match(staff, /Edit Product/);
    assert.doesNotMatch(staff, /Add to cart|href="\/cart"/);
    assert.doesNotMatch(await visit("/home"), /FIND YOUR FAVOURITE/);
    await visit(path + "/edit");
    await visit("/account/login", { role: "customer" }, 303);
    await visit("/account/staff", null, 403);
    assert.equal(await require("../models/account").countDocuments(), 2);
    await visit("/account/logout", {}, 303);
    await visit("/account/orders", null, 302);
});
