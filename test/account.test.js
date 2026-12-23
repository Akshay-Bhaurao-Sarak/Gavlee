const test = require("node:test");
process.env.AUTH_MODE = "live";
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const Account = require("../models/account");
const Listing = require("../models/listing");

test("Guest, customer and staff account flows", async t => {
    let code, destination;
    Object.assign(process.env, {
        SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_USER: "test",
        SMTP_PASS: "test", SMTP_FROM: "store@example.test",
    });
    t.mock.method(require("nodemailer"), "createTransport", options => ({
        async sendMail(message) {
            assert.equal(options.requireTLS, true);
            if (message.to.address.startsWith("failed")) throw new Error("Unavailable");
            code = message.text.match(/\b[0-9]{6}\b/)[0];
        },
    }));
    const original = global.fetch;
    t.mock.method(global, "fetch", (url, options) => {
        if (!(url instanceof URL)) return original(url, options);
        const city = url.searchParams.get("q") || "Mumbai";
        const foreign = city === "London";
        const properties = { name: city, countrycode: foreign ? "GB" : "IN", type: "city" };
        return Response.json({ features: [{ properties, geometry: { coordinates: [73.85, 18.52] } }] });
    });
    const port = Number(process.env.GAVLEE_TEST_PORT || 27017);
    const database = "gavlee_test_" + randomUUID();
    process.env.MONGODB_URI = "mongodb://127.0.0.1:" + port;
    require("../database-config").databaseName = database;
    const server = require("../app").listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.close();
        if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });
    let cookie = "";
    async function visit(path, body, status = 200) {
        const response = await fetch("http://127.0.0.1:" + server.address().port + path, {
            method: body ? "POST" : "GET",
            headers: { cookie, "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
            redirect: "manual",
        });
        destination = response.headers.get("location");
        const html = await response.text();
        assert.equal(response.status, status, path + " " + html.slice(0, 300));
        if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
        return html;
    }

    const email = Date.now()+'@example.test', password = 'test-password-1';
    await visit("/account/login", { email: { $ne: null }, password }, 400);
    assert.doesNotMatch(await visit('/home'), /Track Order|Track Delivery/);
    await visit('/account/track', null, 302);
    assert.doesNotMatch(await visit('/account/login'), /place-fields|name="location"|name="address"/);
    assert.match(await visit('/account/signup'), /place-map.*hidden/);
    const home = { address: 'Test street', location: 'Pune' };
    await visit('/account/signup', {email, password, name: 'Test'}, 400);
    const outside = await visit('/account/signup', {email, password, name: 'Test', address: 'House', location: 'London'}, 422);
    assert.match(outside, /Sorry, we currently deliver only in India/);
    assert.match(outside, /3500/);
    assert.equal(await Account.countDocuments(), 0);
    await visit("/account/signup", { email: "failed" + email, password, name: "Test", ...home }, 400);
    assert.equal(await require("../models/emailChallenge").countDocuments(), 0);
    assert.equal(cookie, "");
    await visit('/account/signup', {email, password, name: 'Test', ...home, role: 'admin'}, 303);
    assert.equal(destination, "/account/verify");
    assert.equal(await Account.countDocuments(), 0);
    assert.match(await visit("/account/verify"), /one-time-code/);
    await visit("/account/verify", { code: "000000" }, 400);
    const pendingCookie = cookie;
    await visit("/account/verify", { code }, 303);
    assert.equal(destination, "/account/orders");
    const sessionCookie = cookie;
    cookie = pendingCookie;
    await visit("/account/verify", { code }, 400);
    cookie = sessionCookie;
    await visit("/listings/new", null, 403);
    const savedCart = await visit('/cart');
    assert.match(savedCart, /Test street, Pune/);
    assert.doesNotMatch(savedCart, /id="newAddressEntry"/);
    await visit('/account/staff', null, 403);
    await visit('/account/staff/alerts', null, 403);
    assert.doesNotMatch(await visit('/home'), /Store Dashboard/);
    assert.match(await visit('/inventor'), /Milk Subscriptions/);
    for (const page of ['orders', 'milk', 'addresses', 'wallet', 'profile', 'support']) assert.match(await visit('/account/'+page), /Log Out/);
    assert.match(await visit('/home'), /Pune, India/);
    await visit('/account/addresses', {label: 'Office', ...home, gate: 'Gate 7'}, 303);
    await visit('/account/location', {action: 'home', ...home, address: 'Home address'}, 200);
    await visit('/account/location', {action: 'drop', address: 'Office 3', location: '@19.1,72.8'});
    const cart = await visit('/cart');
    assert.match(cart, /Office 3, Mumbai/);
    assert.match(cart, /Home address, Pune/);
    for (const [, script] of cart.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(script);
    await visit('/cart/address', { ...home, location: 'London' }, 422);
    const selected = await visit('/cart/address', { ...home, location: 'Saras Baug, Pune', selectedPoint: '@18.50143,73.85293' });
    assert.match(selected, /Saras Baug, Pune/);
    await visit('/account/location', {action: 'home', ...home, location: 'London'}, 422);
    await visit('/account/milk', {litres: 1, start: '2027-01-01', frequency: 'Daily', paused: 'on'}, 303);
    await visit('/account/wallet', {kind: 'Card', last: '1234'}, 303);
    await visit('/account/support', {issue: 'Spoiled milk', details: 'Test report'}, 303);
    assert.match(await visit('/account/wallet'), /1234/);
    assert.match(await visit('/account/milk'), /Vacation mode/);
    await visit('/account/profile', {name: 'Customer', current: password, password: password+'new'}, 303);
    const item = await Listing.create({title: 'Milk', price: '40', stock: 3, storePickup: true});
    const stockPath = '/listings/' + item.id + '/stock';
    await visit(stockPath, { previous: 3, stock: 100 }, 403);
    const body = {items: [{id: item.id, quantity: 1, fulfillment: 'delivery'}], ...home, paymentMethod: 'cod'};
    await visit('/orders', { ...body, location: 'London' }, 422);
    await visit('/orders', { items: [{ id: item.id, quantity: 1, fulfillment: 'pickup' }], paymentMethod: 'pay-at-store' }, 201);
    assert.doesNotMatch(await visit('/home'), /Track Delivery/);
    await visit('/account/track', null, 302);
    const {reference} = JSON.parse(await visit('/orders', {items: body.items, destination: 'drop', paymentMethod: 'cod'}, 201));
    assert.match(await visit('/home'), /Track Delivery/);
    assert.match(await visit('/account/track'), /Office 3, Mumbai/);
    assert.doesNotMatch(await visit('/cart'), /name="destination" value="drop"/);
    assert.match(await visit('/account/orders'), new RegExp(reference));
    assert.equal(JSON.parse(await visit('/account/reorder', {reference}))[0].price, 40);
    await visit('/account/logout', {}, 303);
    await visit('/account/orders', null, 302);
    const guest = JSON.parse(await visit('/orders', body, 201));
    await visit('/account/track', {reference: guest.reference}, 302);
    assert.doesNotMatch(await visit('/cart'), /Track Delivery/);
    await visit('/account/signup', {name: 'Other', email: 'other'+email, password, ...home}, 303);
    await visit("/account/verify", { code }, 303);
    await visit('/account/reorder', {reference}, 404);
    await Account.updateOne({email}, {role: 'staff'});
    await visit('/account/login', {email, password}, 400);
    await visit('/account/login', {email, password: password+'new', address: 'Ignored', location: 'London'}, 303);
    await visit("/account/verify", { code }, 303);
    assert.equal(destination, "/account/staff");
    await visit('/cart', null, 302);
    assert.equal(destination, '/account/staff');
    assert.doesNotMatch(await visit('/account/addresses'), /Ignored/);
    assert.match(await visit('/listings/' + item.id + '/edit'), /Update stock/);
    await visit(stockPath, { previous: 3, stock: 50 }, 409);
    await visit(stockPath, { previous: 0, stock: -1 }, 400);
    await visit(stockPath, { previous: 0, stock: 5 }, 303);
    assert.equal((await Listing.findById(item.id)).stock, 5);
    assert.match(await visit('/account/staff'), /Test report/);
    await visit('/account/staff', {reference, status: 'completed'}, 303);
    assert.match(await visit('/account/orders'), /completed/);
    assert.doesNotMatch(await visit('/home'), /Track Delivery/);

    await t.test("staff restock and live alerts, cached pages and database-free suggestions", async () => {
        await visit('/listings', { listing: { title: "Paneer", price: "50", stock: "2", storePickup: true } }, 302);
        const catalogPage = await visit('/listings');
        assert.match(catalogPage, /id="heroCarousel"[\s\S]*?<\/section>\s*<div class="product-search"[\s\S]*?id="productQuery"[\s\S]*?<h3 class="listings-heading">All Products/);
        assert.doesNotMatch(await visit('/home'), /product-search|search-trigger|productQuery/);
        const query = '/api/products/suggest?q=PAN';
        const [product] = JSON.parse(await visit(query));
        const path = '/listings/' + product.id;
        const currentStock = async () => JSON.parse(await visit('/api/products/stock'))[product.id];
        assert.equal(await currentStock(), 2);
        assert.match(catalogPage, /Limited stock available/);
        for (const [, script] of catalogPage.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(script);
        const db = t.mock.method(mongoose.Query.prototype, 'exec', function () { throw new Error("Unexpected query"); });
        assert.equal(JSON.parse(await visit(query))[0].price, "50");
        assert.equal(db.mock.callCount(), 0);
        db.mock.restore();
        const detail = await visit(path);
        assert.match(detail, /class="new-product-card"/);
        assert.match(detail, /Limited stock available/);
        assert.match(detail, /href="[^"]+\/edit"[^>]*>Edit</);
        assert.doesNotMatch(detail, /quantity-decrease|quantity-increase|Add to cart/);
        const header = detail.slice(detail.indexOf('class="new-product-card-heading"'), detail.indexOf('id="productPurchase"'));
        assert.match(header, /Home Delivery \/ Pick Up from Store available/);
        assert.match(header, /class="detail-back" href="\/listings" aria-label="Return to All Products"[^>]*>\s*<svg/);
        assert.equal(detail.match(/class="detail-back"/g).length, 1);
        assert.doesNotMatch(detail, /← All Products/);
        assert.doesNotMatch(detail, /_method=DELETE/);
        const spy = t.mock.method(Listing, 'findById');
        await visit(path);
        assert.equal(spy.mock.callCount(), 0);
        spy.mock.restore();
        await visit(path + '?_method=PUT', { listing: { title: "Fresh Paneer", price: "65", storePickup: true } }, 302);
        assert.equal(JSON.parse(await visit(query))[0].price, "65");
        assert.match(await visit(path), /Fresh Paneer/);
        const expiry = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
        const batch = { action: "label", code: "PN-22", expiry, units: 2 };
        await visit(path + '/batches', batch, 303);
        await visit(path + '/batches', batch, 409);
        assert.match(await visit('/account/staff/alerts'), /PN-22/);
        await visit('/orders', { items: [{ id: product.id, quantity: 2, fulfillment: "pickup" }], paymentMethod: "pay-at-store" }, 201);
        assert.match(await visit(path), /Out of stock/);
        assert.equal(await currentStock(), 0);
        assert.doesNotMatch(await visit('/account/staff/alerts'), /PN-22/);
        assert.match(await visit('/account/staff'), /PN-22/);
        await visit(path + '/batches', { action: "restock", code: "PN-23", expiry, units: 6 }, 303);
        assert.equal(await currentStock(), 6);
        const catalog = require('../utils/catalog');
        const later = Date.now() + 86400000;
        assert.equal(catalog.alerts().low.some(p => p.id === product.id), false);
        assert.equal(catalog.alerts(later).low.find(p => p.id === product.id).key, 0);
        assert.equal(catalog.alerts(later).low.find(p => p.id === product.id).key, 0);
        assert.equal(await currentStock(), 0);
        await visit(path + '?_method=DELETE', {}, 302);
        assert.deepEqual(JSON.parse(await visit(query)), []);
        await visit(path, null, 404);
    });
});
