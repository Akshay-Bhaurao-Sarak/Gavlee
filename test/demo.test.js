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
    const readiness = await (await fetch("http://127.0.0.1:" + server.address().port + "/ready")).json();
    assert.equal(readiness.transactionSupport, false);
    assert.equal(readiness.milkSchedulerEnabled, false);
    assert.equal(readiness.milkSchedulerDisabledReason, "AUTH_MODE=demo");
    let cookie = "";
    async function visit(path, body, status = 200, headers = {}) {
        const response = await fetch("http://127.0.0.1:" + server.address().port + path, {
            method: body ? "POST" : "GET", headers: { cookie, ...headers },
            body: body instanceof FormData ? body : body && new URLSearchParams(body), redirect: "manual",
        });
        if (path.startsWith("/account/login?")) {
            assert.equal(response.headers.get("referrer-policy"), "same-origin");
        }
        if (path === "/account/logout" && status === 303) assert.equal(response.headers.get("location"), "/");
        if (path === "/account/login" && status === 303) assert.equal(response.headers.get("location"), "/home");
        if (path === "/account/support" && status === 303) {
            assert.match(response.headers.get("location"), /^\/account\/support\?view=tickets&saved=1#ticket-[a-f0-9]{24}$/);
        }
        const html = await response.text();
        assert.equal(response.status, status, path + html.slice(0, 350));
        if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
        return html;
    }
    assert.match(await visit("/home"), /class="demo-login"/);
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
        assert.ok(page.includes("simply click <strong>Sign In</strong> to explore the dashboard."));
        assert.ok(page.includes('<button type="submit">Sign In</button>'));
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
    assert.match(await visit("/account/login"), /type="email"[\s\S]*type="password"/);
    assert.equal(mongoose.connection.name, database + "_demo");
    await visit("/account/signup", {}, 400);
    await visit("/account/login", { role: "admin" }, 400);
    await visit("/account/login", {}, 303);
    assert.match(cookie, /^gavleeDemoSession=/);
    assert.match(await visit("/account/profile"), /Akshay[^]*photoDialog[^]*hidden id="newAddress"/);
    assert.match(await visit("/account/orders"), /Hinjewadi[^]*Wakad/);
    assert.match(await visit("/account/milk"), /Active subscription[^]*1.5 L[^]*Daily/);
    assert.match(await visit("/account/wallet"), /Add balance to wallet/);
    await t.test("Test checkout credits a captured payment once", async sub => {
        process.env.RAZORPAY_KEY_ID = "rzp_test_local";
        process.env.RAZORPAY_KEY_SECRET = "test-secret";
        const original = global.fetch;
        const payment = { id: "pay_test", order_id: "order_test", currency: "INR", amount: 1500, status: "captured" };
        sub.mock.method(global, "fetch", (url, options) => {
            if (url === "https://api.razorpay.com/v1/orders")
                return Response.json({ ...JSON.parse(options.body), id: payment.order_id });
            if (url === "https://api.razorpay.com/v1/payments/pay_test") return Response.json(payment);
            return original(url, options);
        });
        await visit("/account/wallet/create", { amount: "-1" }, 400);
        await visit("/account/wallet/create", { amount: "15" });
        const data = { razorpay_order_id: payment.order_id, razorpay_payment_id: payment.id };
        await visit("/account/wallet/verify", data, 400);
        data.razorpay_signature = require("node:crypto").createHmac("sha256", "test-secret").update("order_test|pay_test").digest("hex");
        payment.amount = 1;
        await visit("/account/wallet/verify", data, 409);
        payment.amount = 1500;
        await Promise.all([visit("/account/wallet/verify", data), visit("/account/wallet/verify", data)]);
        assert.match(await visit("/account/wallet"), /Prepaid balance · ₹15.00/);
    });
    const customer = await visit("/listings");
    assert.match(customer, /Add to cart/);
    assert.doesNotMatch(customer, /Edit Product|Add Products/);
    const path = "/listings/" + (await require("../models/listing").findOne()).id;
    assert.match(await visit(path), /Add to cart/);
    await visit(path + "/edit", null, 403);
    assert.match(await visit("/cart"), /value="online"><span><strong>Pay online/);
    process.env.RAZORPAY_KEY_ID = "rzp_live_unavailable";
    assert.match(await visit("/cart"), /value="online" disabled/);
    await visit("/orders", { paymentMethod: "online" }, 403);
    const customerHome = await visit("/home");
    assert.match(customerHome, /Find your favourites/);
    assert.equal(customerHome.match(/Raise a Ticket/g)?.length, 1);
    const ticketForm = new FormData();
    ticketForm.set("reference", "");
    ticketForm.set("issue", "General enquiry");
    ticketForm.set("details", "Weekend pickup hours");
    ticketForm.set("photo", new Blob([]), "");
    await visit("/account/support", ticketForm, 303, browser);
    const receipt = await visit("/account/support?view=tickets&saved=1");
    assert.match(receipt, /Ticket sent to the store manager[^]*Weekend pickup hours/);
    await visit("/account/login", { role: "staff" }, 303, browser);
    const queue = "/account/staff?view=support";
    const tickets = await visit(queue);
    assert.match(tickets, /Weekend pickup hours/);
    const report = tickets.match(/Weekend pickup hours[^]*?name="report" value="([a-f0-9]+)"/)[1];
    assert.ok(receipt.includes('id="ticket-' + report + '"'));
    assert.match(tickets, /Open tickets[^]*Akshay[^]*Weekend pickup hours/);
    for (const name of ["Vaishali Patil","Pranav Joshi","Mrunal Kulkarni","Nilesh More","Kavita Iyer"]) assert.ok(tickets.includes(name));
    const replyPage = queue + "&detail=" + report;
    assert.match(await visit(replyPage), /Weekend pickup hours[^]*name="reply"/);
    await visit(replyPage, { action: "reply", report, reply: "Pickup starts at 7 am." }, 303, browser);
    assert.match(await visit(queue), /Open query[^]*Weekend pickup hours[^]*Pickup starts at 7 am/);
    await visit("/account/login", { role: "customer" }, 303, browser);
    assert.match(await visit("/account/support"), /View tickets/);
    const history = "/account/support?view=tickets";
    const inbox = await visit(history);
    assert.match(inbox, /Pickup starts at 7 am/);
    const reply = inbox.match(/name="reply" value="([a-f0-9]{24})"/)[1];
    await visit("/account/support/reply", {report,reply:"  "}, 400, browser);
    await visit("/account/support/reply", {report,reply:"Does that include Sundays?"}, 303, browser);
    await visit("/account/support/acknowledge", {report,reply}, 409, browser);
    assert.match(await visit(history), /Team Gavlee[^]*Pickup starts at 7 am[^]*You[^]*Does that include Sundays/);
    await visit("/account/login", { role: "staff" }, 303, browser);
    assert.match(await visit(replyPage), /Customer replied[^]*Akshay[^]*Does that include Sundays/);
    await visit(replyPage, {action:"reply",report,reply:"Yes, every Sunday."}, 303, browser);
    await visit("/account/login", { role: "customer" }, 303, browser);
    const latest = (await visit(history)).match(/name="reply" value="([a-f0-9]{24})"/)[1];
    await visit("/account/support/acknowledge", {report,reply:latest}, 303, browser);
    await visit("/account/support/reply", {report,reply:"Closed"}, 409, browser);
    await visit("/account/login", { role: "staff" }, 303, browser);
    assert.match(await visit(queue + "&state=closed"), /Weekend pickup hours[^]*Acknowledged and closed/);
    await visit(replyPage, { action: "reply", report, reply: "Late" }, 409, browser);
    assert.doesNotMatch(await visit(queue), /Weekend pickup hours/);
    await visit(queue + "&state=closed", { action: "reopen", report }, 303, browser);
    assert.match(await visit(queue), /Weekend pickup hours/);
    await visit(queue, { action: "invalid", report }, 303, browser);
    assert.doesNotMatch(await visit(queue), /Weekend pickup hours/);
    assert.match(await visit(queue + "&state=closed"), /Weekend pickup hours[^]*Invalid[^]*Reopen ticket/);
    await visit(queue, { action: "invalid", report }, 409, browser);
    const milkLog = await visit("/account/staff?view=milk");
    for (const label of ["Mrunal Kulkarni","Daily","Alternate days","Active","Deactivated","Paused","Aundh"]) assert.ok(milkLog.includes(label),label);
    assert.doesNotMatch(milkLog, /Upcoming/);
    const milkDetail = milkLog.match(/href="([^"]+)" aria-label="View Kavita Iyer"/)[1].replace("&amp;", "&");
    const details = await visit(milkDetail);
    assert.match(details, /Tomorrow’s automatic delivery <strong>0.5 L/);
    assert.match(details, /Morning milk[^]*Subscription type[^]*Weekly[^]*From[^]*To[^]*Address/);
    assert.doesNotMatch(details, /No run today|Scheduler disabled|All subscriptions/);
    const paymentLog = await visit("/account/staff?view=payments");
    for (const label of ["PUN-KOT-8101","Completed","In progress","Awaiting review","Not initiated","Failed","Duplicate charge"]) assert.ok(paymentLog.includes(label),label);
    const paymentDetail = paymentLog.match(/href="([^"]+)" aria-label="View PUN-KOT-8101"/)[1].replace("&amp;", "&");
    const paymentPage = await visit(paymentDetail);
    assert.match(paymentPage, /class="store-back" href="\/account\/staff\?view=payments"[^]*STORE OPERATIONS/);
    assert.doesNotMatch(paymentPage, /All payments/);
    const managerProfile = await visit("/manage/profile");
    assert.match(managerProfile, /Gavlee Store, Shivajinagar,<\/small><strong>Pune/);
    assert.match(managerProfile, /Location<\/dt><dd>Gavlee Store, Shivajinagar, Pune/);
    await t.test("Unexpected async failures return safe JSON and HTML", async sub => {
        sub.mock.method(require("../models/order"), "findById", () => ({
            async lean() { throw new Error("private database details"); },
        }));
        for (const accept of ["application/json", "text/html"]) {
            const body = await visit(paymentDetail, null, 500, { accept });
            assert.doesNotMatch(body, /private database details|Error:|at Context/);
            if (accept === "application/json") assert.match(JSON.parse(body).error, /Something went wrong/);
            else assert.match(body, /<!doctype html>[^]*Something went wrong/);
        }
    });
    const inventory = await visit("/account/staff?view=inventory");
    assert.match(inventory, /Available stock[^]*Expiring soon[^]*Reorder required[^]*Expired stock[^]*Suggested reorder/);
    assert.match(inventory, /COW MILK[^]*Made 30 December 2026[^]*1 January 2027[^]*Manage batches for COW MILK/);
    assert.match(inventory, /AMARAKHAND[^]*28 February 2027/);
    const settings = await visit("/manage/settings");
    assert.equal((settings.match(/<input readonly/g) || []).length, 5);
    await visit("/manage/settings", {action:"store",opens:"06:15",closes:"21:30",branch:"Changed",gst:"Changed"},303,browser);
    const updated = await visit("/manage/settings");
    assert.match(updated, /06:15[^]*21:30/);
    assert.doesNotMatch(updated, /value="Changed"/);
    const managerHome = await visit("/home");
    for (const [page, role] of [[customerHome, "customer"], [managerHome, "staff"]]) {
        const navbar = page.match(/<nav class="navbar[^]*?<\/nav>/)[0];
        assert.match(navbar, /<form class="demo-login"[^]*?<\/form>[^]*?<details id="accountMenu"[^]*?account-identity[^]*?profile.png/);
        assert.ok(navbar.includes('value="' + role + '" checked'));
        assert.doesNotMatch(page, /demo-bar|aria-label="[^"]*demo/i);
        const markup = page.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
        assert.doesNotMatch(markup, />[^<]*\bdemo\b[^<]*</i);
    }
    assert.doesNotMatch(managerHome, /Find your favourites|Shared demo|Use sample details only/);
    assert.match(await visit("/listings"), /demo-roles[^]*Staff &amp; Roles/);
    await visit("/account/staff");
    const menu = managerHome.match(/<details id="accountMenu"[^]*?<\/details>/)[0];
    assert.deepEqual([...menu.matchAll(/href="([^"]+)"/g)].map(match=>match[1]),
        ["profile","staff","shifts","payroll","settings","activity"].map(key=>"/manage/"+key));
    assert.match(menu, /Log Out/);
    assert.doesNotMatch(customerHome, /href="\/manage\//);
    assert.doesNotMatch(await visit("/manage/staff?tab=1"), /name="payout"/);
    await visit("/manage/profile", {action:"duty",state:"on"}, 403, browser);
    assert.doesNotMatch(menu,/duty-toggle|example.invalid/);
    assert.match(menu,/Sandeep Deshmukh/);
    const directory=await visit("/manage/staff");
    assert.match(directory,/All employees · 12/);
    assert.doesNotMatch(directory,/Practice workspace|sample details/i);
    assert.match(await visit("/manage/shifts?tab=1"),/Omkar Gaikwad/);
    assert.match(await visit("/manage/payroll?tab=2"),/Aditi Kulkarni/);
    assert.match(await visit("/manage/staff"),/All employees · 12/);
    assert.match(await visit("/manage/profile"), /On duty/);
    await visit("/manage/profile", {action:"end-shift"}, 303, browser);
    assert.match(await visit("/manage/profile"), /Off duty[^]*Start shift/);
    await visit("/manage/profile", {action:"start-shift"}, 303, browser);
    assert.match(await visit("/manage/profile"), /On duty[^]*End shift/);
    const first=directory.match(/staff\?id=([a-f0-9]{24})/)[1];
    const day=new Date(Date.now()+19800000).toISOString().slice(0,10);
    const previous = new Date(day);
    previous.setUTCDate(1);
    previous.setUTCMonth(previous.getUTCMonth()-1);
    const firstDay = previous.toISOString().slice(0,10);
    const log = await visit("/manage/shifts?tab=0&day="+firstDay);
    assert.ok(log.includes('datetime="'+firstDay+'"'));
    assert.match(log, /Aditi Kulkarni[^]*name="start" value="05:00"[^]*Paid month/);
    await visit("/manage/shifts",{action:"roster",day,employee:first,shift:"Evening"},303,browser);
    await visit("/manage/staff");
    const {Ledger}=require("../models/workforce");
    const ledger=await Ledger.findOne({employee:first,month:day.slice(0,7)});
    assert.equal(ledger.days.find(row=>row.date===day).shift,"Evening");
    const seeded=tickets.match(/Vaishali Patil[^]*?name="report" value="([a-f0-9]+)"/)[1];
    await visit(queue,{action:"resolve",report:seeded},303,browser);
    await require("../utils/storeFixtures").seedCustomers();
    assert.doesNotMatch(await visit(queue),/Vaishali Patil/);
    const staff = await visit("/listings");
    assert.match(staff, /edit-product">Edit Product/);
    assert.doesNotMatch(staff, /Add to cart|href="\/cart"/);
    assert.doesNotMatch(await visit("/home"), /FIND YOUR FAVOURITE/);
    await visit(path + "/edit");
    await visit("/account/login", { role: "customer" }, 303, browser);
    assert.match(await visit("/cart"), /PCMC, Pune/);
    await visit("/account/staff", null, 403);
    assert.equal(await require("../models/account").countDocuments(), 7);
    await visit("/account/logout", {}, 303);
    await visit("/account/orders", null, 302);
    const profile = { role: "customer", visitor: require("node:crypto").randomUUID(),
        name: "Sample", address: "42 Lake Street", location: "Wakad, Pune" };
    await visit("/account/signup", { ...profile, role: "staff" }, 400);
    await visit("/account/signup", profile, 303);
    const cart = await visit("/cart");
    assert.match(cart, /class="confirmed-address">[^]*42 Lake Street, Wakad, Pune/);
    assert.doesNotMatch(cart, /Use another address/);
    assert.match(cart, /<div id="deliveryMap"[^]*data-point="42 Lake Street, Wakad, Pune"/);
    assert.match(cart, /<iframe title="Delivery address on Google Maps"[^]*output=embed&amp;t=h&amp;q=42%20Lake%20Street%2C%20Wakad%2C%20Pune/);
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
