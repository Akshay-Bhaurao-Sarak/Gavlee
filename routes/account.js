const accountOriginAllowed = require("../utils/accountOrigin");
const router = require("express").Router();
const crypto = require("node:crypto");
const scrypt = require("node:util").promisify(crypto.scrypt);
const Account = require("../models/account");
const Order = require("../models/order");
const MilkCashback = require("../models/milkCashback");
const milkJobs = require("../jobs/milk");
const Listing = require("../models/listing");
const planner = require("../utils/planning");

const { addressFrom, LocationError } = require("../utils/location");
const staffOps = require("./staff");
const activeDelivery = member => ({
    account: member._id, fulfillment: { $in: ["delivery", "mixed"] },
    status: { $in: ["placed", "preparing", "packed", "out for delivery"] },
});

const cookie = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" };
const lifetime = 7 * 86400000;
const digest = token => crypto.createHash("sha256").update(token).digest("hex");
const field = (value, max = 100) => typeof value === "string" ? value.trim().slice(0, max) : "";

function sessionName(res) {
    return res.app.locals.demo ? "gavleeDemoSession" : "gavleeSession";
}

// Translate older generated labels for display without migrating stored accounts.
function displayProfile(member) {
    if (member.isStaff && ["Store Manager","Demo Manager"].includes(member.name)) {
        const manager = require("../utils/storeFixtures").manager;
        Object.assign(member, manager, { onDuty: member.onDuty ?? manager.onDuty });
    }
    if (["Demo Customer", "Customer"].includes(member.name)) member.name = "Akshay";
    if (!member.isStaff && !member.demoMilkInitialized && !member.milk.frequency) {
        member.milk = sampleMilk();
    }
    for (const place of member.addresses) {
        if (place.address === "Demo House" || (place.address === "Sample House" && place.area === "PCMC, Pune")) place.address = defaultHome.address;
    }
}

async function identify(req, res, next) {
    const token = req.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(sessionName(res) + "="))?.split("=")[1];
    res.locals.member = /^[a-f0-9]{64}$/.test(token) ? await Account.findOne({ session: digest(token), expires: { $gt: new Date() } }) : null;
    if (req.app.locals.demo && req.method === "GET" && res.locals.member) displayProfile(res.locals.member);
    res.locals.canTrack = Boolean(res.locals.member && req.method === "GET" &&
        await Order.exists(activeDelivery(res.locals.member)));
    res.set("Cache-Control", "private, no-store");
    next();
}

async function passwordHash(password, salt = crypto.randomBytes(16).toString("hex")) {
    const key = await scrypt(password, salt, 64, { N: 32768, maxmem: 67108864 });
    return salt + ":" + key.toString("hex");
}
async function matches(account, password) {
    const result = await passwordHash(password, account?.passwordHash.split(":")[0]);
    return account && crypto.timingSafeEqual(Buffer.from(result), Buffer.from(account.passwordHash));
}
async function signIn(account, res) {
    const token = crypto.randomBytes(32).toString("hex");
    account.session = digest(token);
    account.expires = new Date(Date.now() + lifetime);
    await account.save();
    res.cookie(sessionName(res), token, { ...cookie, maxAge: lifetime });
}

const { demoProfile, defaultHome } = require("../utils/demoProfile");

function sampleMilk() {
    return { frequency: "Daily", litres: 1.5, start: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10), paused: false };
}

async function demoLogin(req, res) {
    const profile = demoProfile(req.body);
    if (req.params.page === "signup" && !profile) return res.sendStatus(400);
    const role = req.body?.role || "customer";
    if (!["customer", "staff"].includes(role)) return res.sendStatus(400);
    const staff = role === "staff";
    const previous = res.locals.member;
    // Keep the same visitor's two demo profiles across role switches.
    const visitor = profile?.id || previous?.email.split("@")[0].split("-")[0] || crypto.randomBytes(16).toString("hex");
    const email = visitor + "-" + role + "@example.invalid";
    const account = await Account.findOne({ email }) || new Account({
        role, email, ...(staff ? require("../utils/storeFixtures").manager : { name: profile?.name || "Akshay", milk: sampleMilk(), demoMilkInitialized: true }),
        passwordHash: crypto.randomBytes(64).toString("hex"),
        addresses: [profile?.home || defaultHome],
    });
    if (!staff && account.addresses[0]?.address === "Demo House" && account.addresses[0].area === "Pune") {
        account.addresses.set(0, defaultHome);
    }
    if (previous && !previous._id.equals(account._id)) {
        await Account.updateOne({ _id: previous._id }, { $unset: { session: 1, expires: 1 } });
    }
    await signIn(account, res);
    return res.redirect(303, "/home");
}

const Challenge = require("../models/emailChallenge");
const mail = require("../utils/mail");
const verificationLifetime = 10 * 60000;

// Only a digest is persisted. Delivery happens outside the request so that
// SMTP latency cannot disclose whether an address has an account.
async function requestReset(email) {
    const token = crypto.randomBytes(16).toString("hex");
    const resetDigest = digest(token);
    const result = await Account.updateOne({
        email, $or: [{ resetExpires: null }, { resetExpires: { $lte: new Date(Date.now() + verificationLifetime - 60000) } }],
    }, { $set: { resetDigest, resetExpires: new Date(Date.now() + verificationLifetime) } });
    if (!result.modifiedCount) return;
    try { await mail.sendCode(email, token, true); }
    catch (error) {
        await Account.updateOne({ email, resetDigest }, { $unset: { resetDigest: 1, resetExpires: 1 } });
        throw error;
    }
}

async function challenge(user, res, fail, prior) {
    const secret = crypto.randomBytes(32).toString("hex");
    const code = crypto.randomInt(100000, 1000000).toString();
    const browser = digest(secret);
    const now = Date.now();
    try {
        await Challenge.replaceOne({
            _id: user.email, ...(prior ? { browser: prior } : {}), sent: { $lte: new Date(now - 60000) },
        }, {
            _id: user.email, browser, proof: digest(secret + code), attempts: 5,
            sent: new Date(now), expires: new Date(now + verificationLifetime),
            passwordHash: user.passwordHash,
            ...(user.isNew ? { registration: { name: user.name, addresses: user.addresses.toObject() } }
                : { account: user._id }),
        }, { upsert: true });
    } catch (error) {
        if (error.code === 11000) return fail("Wait a minute before requesting another code.");
        throw error;
    }
    try {
        await mail.sendCode(user.email, code);
    } catch {
        await Challenge.deleteOne({ browser });
        console.error("Verification email failed. Check SMTP configuration and connectivity.");
        return fail("We couldn't send a verification email. Please try again later.");
    }
    res.cookie("gavleeVerify", secret, { ...cookie, maxAge: verificationLifetime });
    return res.redirect(303, "/account/verify");
}

function verificationCookie(req) {
    return req.headers.cookie?.match(/(?:^|;\s*)gavleeVerify=([a-f0-9]{64})(?:;|$)/)?.[1];
}

async function verify(req, res, fail) {
    const secret = verificationCookie(req);
    if (req.body?.action === "resend" && secret) {
        const browser = digest(secret);
        const prior = await Challenge.findOne({ browser, expires: { $gt: new Date() }, attempts: { $gt: 0 } });
        if (!prior) return fail("Code expired. Please restart sign-in.");
        if (Date.now() - prior.sent.getTime() < 60000) return fail("Wait a minute before requesting another code.");
        const user = prior.registration
            ? new Account({ ...prior.registration, email: prior._id, passwordHash: prior.passwordHash })
            : await Account.findOne({ _id: prior.account, email: prior._id, passwordHash: prior.passwordHash }).select("+passwordHash");
        if (!user) return fail("Please restart sign-in.");
        return challenge(user, res, fail, browser);
    }
    const code = req.body?.code;
    const invalid = () => fail("Invalid or expired code. Try again or restart sign-in.");
    if (!secret || typeof code !== "string" || !/^\d{6}$/.test(code)) return invalid();
    const query = { browser: digest(secret), expires: { $gt: new Date() }, attempts: { $gt: 0 } };
    const proof = digest(secret + code);
    const pending = await Challenge.findOneAndDelete({ ...query, proof });
    if (!pending) {
        await Challenge.updateOne({ ...query, proof: { $ne: proof } }, { $inc: { attempts: -1 } });
        return invalid();
    }
    const { passwordHash, registration, account, _id: email } = pending;
    const user = registration ? new Account({ ...registration, email, passwordHash })
        : await Account.findOne({ _id: account, email, passwordHash });
    if (!user) return invalid();
    await signIn(user, res);
    res.clearCookie("gavleeVerify", cookie);
    return res.redirect(303, user.isStaff ? "/home" : "/account/orders");
}

const ticketIssues = ["General enquiry", "Missed delivery", "Spoiled milk", "Missing crate", "Wrong item", "Other"];
const pages = {
    forgot: "Forgot password", reset: "Reset password", verify: "Verify your email",
    login: "Log In", signup: "Create Account", track: "Track Delivery",
    orders: "My Orders", milk: "Milk Subscriptions",
    wallet: "Gavlee Wallet / Payments", profile: "Edit Profile", support: "Raise a Ticket",
    staff: "Store Dashboard",
};
const { z } = require("zod");
const credentials = z.object({
    email: z.string().trim().max(254).email().toLowerCase(),
    password: z.string().min(10).max(128),
});
router.use("/:page", (req, res, next) => {
    const { page } = req.params;
    if (!Object.hasOwn(pages, page) && !["logout", "reorder", "location"].includes(page)) return res.sendStatus(404);
    if (!["login", "signup", "forgot", "reset", "verify"].includes(page) && !res.locals.member) return res.redirect("/account/login");
    if (req.app.locals.demo && ["verify", "forgot", "reset"].includes(page)) return res.sendStatus(403);
    if (page === "profile" && res.locals.member?.isStaff && !req.params.id) {
        if (req.method !== "GET" && req.method !== "HEAD") return res.sendStatus(403);
        if (req.path === "/") return res.redirect("/manage/profile");
    }
    if (page === "track" && !res.locals.canTrack) return res.redirect("/account/orders");
    if (page === "staff" && !res.locals.member.isStaff) return res.sendStatus(403);
    if (req.method === "POST") {
        if (!accountOriginAllowed(req)) return res.sendStatus(403);
    }
    next();
});

async function render(req, res, message = "") {
    const { page } = req.params;
    const { member } = res.locals;
    if (!Object.hasOwn(pages, page)) return res.sendStatus(404);
    if (page === "verify") {
        const secret = verificationCookie(req);
        const challenge = secret && await Challenge.findOne({ browser: digest(secret) }).select("sent").lean();
        res.locals.resendDelay = challenge ? Math.max(0, challenge.sent.getTime() + 60000 - Date.now()) : 0;
    }
    if (page === "staff" && req.query.view === "orders") return res.redirect("/account/staff?view=inventory#queue");
    const section = page === "staff" ? req.query.view || "" : "";
    if (typeof section !== "string" || (section && !Object.hasOwn(req.app.locals.staffLinks, section))) return res.sendStatus(404);
    const show = key => page === "staff" && (!section || section === key);
    const { after, stock = "" } = req.query;
    if (section === "inventory") {
        if (after !== undefined && (typeof after !== "string" || !/^[a-f0-9]{24}$/i.test(after))) return res.sendStatus(400);
        if (typeof stock !== "string" || (stock && !Object.hasOwn(planner.filters, stock))) return res.sendStatus(400);
    }
    const planning = show("inventory") ? await planner.plan() : [];
    const stockView = section === "inventory" ? planner.overview(planning, stock, after) : null;
    const shelfLife = require("../utils/demoShelfLife");
    if (stockView && req.query.partial === "stock") {
        return res.render("includes/stockQueue", { stockView, shelfLife });
    }
    const closed = section === "support" && req.query.state === "closed";
    const detail = ["milk", "payments", "support"].includes(section) ? req.query.detail : undefined;
    if (detail !== undefined && (typeof detail !== "string" || !/^[a-f0-9]{24}$/.test(detail))) return res.sendStatus(400);
    const offset = ["milk", "payments"].includes(section) ? Number(req.query.offset || 0) : 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000000) return res.sendStatus(400);
    const selected = section === "payments" && detail ? await Order.findById(detail).lean() : null;
    if (section === "payments" && detail && !selected) return res.sendStatus(404);
    const scope = selected ? selected.account ? { account: selected.account } : { _id: selected._id } : {};
    const payments = section === "payments" ? await Order.find(scope)
        .select("customer reference total paymentMethod status createdAt paymentNote refundState refundId creditPaise remedy")
        .sort({ _id: -1 }).skip(offset).limit(41).lean() : [];
    const orders = page === "track" ? await Order.find(activeDelivery(member)).sort("-createdAt")
        : page === "orders" ? await Order.find({ account: member._id }).sort("-createdAt")
        : page === "wallet" ? await Order.find({ account: member._id, paymentMethod: "wallet" }).sort("-milkDay").limit(10)
        : show("inventory") ? await Order.find({ status: { $in: staffOps.active } }).sort("createdAt") : [];
    const customers = show("milk") || show("support") ? await Account.find(
        section === "milk" ? { "milk.frequency": { $exists: true }, ...(detail ? { _id: detail } : {}) } :
        section === "support" ? { reports: { $elemMatch: { resolved: closed, ...(detail ? { _id: detail } : {}) } } } :
        { $or: [{ "milk.frequency": { $exists: true } }, { "reports.resolved": false }] }
    ).select("name email phone hasPhoto addresses milk milkRun reports").sort({ name: 1, _id: 1 })
        .skip(section === "milk" && !detail ? offset : 0).limit(section === "milk" ? 41 : 0) : [];
    if (["milk", "support"].includes(section) && detail && !customers.length) return res.sendStatus(404);
    if (req.app.locals.demo) {
        customers.forEach(displayProfile);
        for (const order of orders) {
            if (order.customer?.name === "Demo Customer") order.customer.name = "Customer";
            if (order.address) order.address = order.address.replace(/^Demo House(?=,|$)/, defaultHome.address);
        }
    }
    if (show("support") && res.app.locals.transactions) {
        const references = customers.flatMap(c => c.reports.filter(r => !r.resolved && r.reference).map(r => r.reference));
        const eligible = references.length ? await Order.find({ reference: { $in: references },
            status: "completed", remedy: null, total: { $gt: 0 } }).select("account reference").lean() : [];
        res.locals.remedies = new Map(eligible.map(order => [order.reference, String(order.account)]));
    }
    const milkQuote = page === "milk" && req.app.locals.milkEnabled ? await milkJobs.quote() : null;
    const credits = page === "wallet" ? await MilkCashback.find({ account: member._id }).sort("-month").limit(12) : [];
    const inventory = page === "staff" ? require("../utils/catalog").alerts() : null;
    const review = show("payments") && (!section || selected) ? await Order.find({ ...scope,
        $or: [{ status: "pending", createdAt: { $lt: new Date(Date.now() - 30 * 60000) } },
            { status: "payment-review" }],
    }).sort({ status: 1, createdAt: 1 }).select("refundState refundId status reference total createdAt razorpayOrderId paymentMethod").lean() : [];
    if (req.method === "GET" && show("inventory") && typeof req.query.updated === "string" && /^[a-f0-9]{24}$/.test(req.query.updated)) {
        const changed = orders.find(order => order.id === req.query.updated) ||
            await Order.findOne({ _id: req.query.updated, status: "completed" }).select("reference status fulfillment");
        if (changed) res.locals.queueUpdate = changed;
    }
    const ops = page === "staff" ? await staffOps.overview(section, customers, selected && scope, orders) : null;
    if (page === "support") {
        res.locals.ticketIssues = ticketIssues;
        if (req.query.view !== "tickets") {
            res.locals.supportOrders = await Order.find({ account: member._id }).select("reference").sort("-createdAt").lean();
        }
        res.locals.supportIssue = req.body?.issue;
        res.locals.supportText = req.body?.details;
        res.locals.supportReference = req.body?.reference ?? req.query.reference;
    }
    if (section === "support" && req.method === "GET") {
        message = new Map([["resolve","Ticket moved to Closed tickets."], ["invalid","Ticket marked invalid and moved to Closed tickets."],
            ["reply","Reply sent."], ["reopen","Ticket reopened."], ["credit","Wallet credited. Ticket closed."],
            ["replace","Replacement order created. Ticket closed."]]).get(req.query.result) || message;
    }
    const viewTickets = page === "support" && req.query.view === "tickets";
    res.render("account", { staffActive: staffOps.active, viewTickets, shelfLife, closed, payments, selected, offset, detail, stockView, section, ops, planning, review, inventory, page, title: viewTickets ? "My tickets" : req.app.locals.staffLinks[section] || res.locals.loginTitle || pages[page], message, orders, customers, milkQuote, credits });
}
router.get("/staff/alerts", (req, res) => {
    res.render("includes/stockAlerts", { inventory: require("../utils/catalog").alerts() });
});
const evidence = require("./evidence");
router.get("/support/:id/evidence", evidence.show);
router.get("/profile/:id/photo", evidence.avatar);
router.post("/profile/photo/delete", evidence.deleteAvatar);
require("./wallet").install(router);
router.post("/profile/photo", require("express-rate-limit").rateLimit({ windowMs: 60000, limit: 6 }),
    evidence.parse, evidence.read, evidence.uploadAvatar);
router.post("/support/reply", require("express-rate-limit").rateLimit({ windowMs: 60000, limit: 15 }), async (req, res) => {
    const { report, reply } = req.body || {};
    if (typeof report !== "string" || !/^[a-f0-9]{24}$/.test(report) ||
        typeof reply !== "string" || !reply.trim() || reply.length > 1200) return res.sendStatus(400);
    const result = await Account.updateOne(
        { _id: res.locals.member._id, reports: { $elemMatch: { _id: report, resolved: false, "replies.0": { $exists: true } } } },
        { $push: { "reports.$.replies": { author: "customer", text: reply.trim(), sent: new Date() } }, $inc: { __v: 1 } }
    );
    if (!result.modifiedCount) return res.sendStatus(409);
    res.redirect(303, "/account/support?view=tickets#ticket-" + report);
});
router.post("/support/acknowledge", async (req, res) => {
    const { report, reply } = req.body || {};
    if (![report, reply].every(id => typeof id === "string" && /^[a-f0-9]{24}$/.test(id))) return res.sendStatus(400);
    const member = res.locals.member;
    const ticket = member.reports.id(report);
    if (!ticket || ticket.resolved || ticket.replies.at(-1)?.id !== reply || ticket.replies.at(-1).author === "customer") return res.sendStatus(409);
    const result = await Account.updateOne(
        { _id: member._id, __v: member.__v, "reports._id": report },
        { $set: { "reports.$.resolved": true, "reports.$.resolution": "Acknowledged and closed" }, $inc: { __v: 1 } }
    );
    if (!result.modifiedCount) return res.sendStatus(409);
    res.redirect(303, "/account/support?view=tickets#ticket-" + report);
});
router.post("/support", require("express-rate-limit").rateLimit({ windowMs: 60000, limit: 10 }), evidence.parse, evidence.read);
router.get("/:page", (req, res) => render(req, res, req.query.saved === "1" ? (req.params.page === "support" ? "Ticket sent to the store manager." : "Changes saved.") : ""));

router.post("/reorder", async (req, res) => {
    const order = await Order.findOne({ account: res.locals.member._id, reference: field(req.body.reference) });
    if (!order) return res.sendStatus(404);
    if (order.milkDay) return res.status(409).json({ error: "Manage morning deliveries under Milk Subscriptions." });
    const products = await Listing.find({ hidden: { $ne: true }, _id: { $in: order.items.map(item => item.listing) } });
    const cart = [];
    const totals = new Map();
    for (const item of order.items) {
        const product = products.find(p => p._id.equals(item.listing));
        const option = item.flavour && product?.getFlavourOptions().find(o => o.name === item.flavour);
        const price = Number(item.flavour ? option?.price : product?.price);
        if (!product || !Number.isFinite(price)) return res.status(409).json({ error: item.title + " is no longer available." });
        const quantity = (totals.get(product.id) || 0) + item.quantity;
        totals.set(product.id, quantity);
        if (quantity > require("../utils/catalog").available(product))
            return res.status(409).json({ error: product.title + " has insufficient stock. Choose a smaller quantity from Products." });
        cart.push({ id: product.id, title: product.title, image: product.image, flavour: item.flavour || "", price, quantity: item.quantity });
    }
    res.json(cart);
});

router.post("/:page", async (req, res, next) => {
    const { page } = req.params;
    const b = req.body || {};
    const member = res.locals.member;
    const fail = message => render(req, res.status(400), message);
    const name = field(b.name, 70);
    const password = typeof b.password === "string" ? b.password : "";
    const validPassword = password.length >= 10 && password.length <= 128;
    try {
        switch (page) {
        case "forgot": {
            const email = credentials.shape.email.safeParse(b.email);
            if (!email.success) return fail("Enter a valid email address.");
            void requestReset(email.data).catch(() => console.error("Password reset delivery failed"));
            return res.redirect(303, "/account/reset");
        }
        case "reset": {
            if (!validPassword) return fail("Use a password of 10–128 characters.");
            if (typeof b.code !== "string" || !/^[0-9a-f]{32}$/.test(b.code)) return fail("Invalid or expired reset code.");
            const hash = await passwordHash(password);
            const result = await Account.updateOne({
                resetDigest: digest(b.code), resetExpires: { $gt: new Date() },
            }, {
                $set: { passwordHash: hash }, $inc: { __v: 1 },
                $unset: { session: 1, expires: 1, resetDigest: 1, resetExpires: 1 },
            });
            if (!result.modifiedCount) return fail("Invalid or expired reset code.");
            return res.redirect(303, "/account/login");
        }
        case "verify": return await verify(req, res, fail);
        case "signup":
        case "login": {
            if (req.app.locals.demo) return await demoLogin(req, res);
            const parsed = credentials.safeParse(b);
            if (!parsed.success) return fail("Enter an email and a password of 10–128 characters.");
            const { email, password } = parsed.data;
            let user;
            if (page === "signup") {
                if (!name) return fail("Enter your name.");
                const home = await addressFrom(b);
                if (await Account.exists({ email })) return fail("That email is already registered. Please log in.");
                user = new Account({ name, email, addresses: [{ ...home, label: "Home" }], passwordHash: await passwordHash(password) });
            } else {
                user = await Account.findOne({ email }).select("+passwordHash");
                if (!await matches(user, password)) return fail("Check your email and password.");
            }
            return await challenge(user, res, fail);
        }
        case "logout":
            await Account.updateOne({ _id: member._id }, { $unset: { session: 1, expires: 1 } });
            res.clearCookie(sessionName(res), cookie);
            return res.redirect(303, "/");
        case "location": {
            if (b.action === "reset") member.drop = undefined;
            else {
                const place = await addressFrom(b);
                if (b.action === "home") {
                    member.addresses.set(0, { ...place, label: "Home" });
                    member.drop = undefined;
                } else if (b.action === "drop") member.drop = place;
                else return res.sendStatus(400);
            }
            await member.save();
            return res.json({ saved: true });
        }
        case "profile": {
            if (b.accountSection === "address") {
                const error = await updateAddress(member, b);
                if (error) return fail(error);
                await member.save();
                return res.redirect(303, "/account/profile?saved=1#profile-addresses");
            }
            if (b.accountSection === "details") {
                if (!name) return fail("Enter your name.");
                member.name = name;
                member.phone = field(b.phone, 20);
                break;
            }
            if (b.accountSection !== "preferences") {
                if (!name) return fail("Enter your name.");
                member.name = name;
                member.phone = field(b.phone, 20);
            }
            member.sms = b.sms === "on";
            member.whatsapp = b.whatsapp === "on";
            if (password && req.app.locals.demo) return fail("Password changes are unavailable for this profile.");
            if (password) {
                const current = await Account.findById(member._id).select("+passwordHash");
                if (!validPassword || !await matches(current, fieldPassword(b.current))) return fail("Check your current password and use 10–128 characters for the new password.");
                member.$set({ resetDigest: undefined, resetExpires: undefined });
                member.markModified("resetDigest");
                member.markModified("resetExpires");
                member.passwordHash = await passwordHash(password);
                await signIn(member, res);
                return res.redirect(303, "/account/profile?saved=1");
            }
            break;
        }
        case "milk": {
            if (req.app.locals.demo) member.demoMilkInitialized = true;
            if (b.action === "cancel") member.milk = {};
            else {
                const litres = Number(b.litres);
                const start = field(b.start);
                if (!member.addresses[0]?.area || !["Daily", "Alternate days"].includes(b.frequency) ||
                    !Number.isInteger(litres * 2) || litres < 0.5 || litres > 20 ||
                    !milkJobs.validDay(start)) return fail("Save an address and choose a valid schedule.");
                const skipDates = [...new Set(field(b.skipDates, 1000).split(/[\s,]+/).filter(Boolean))].sort();
                if (skipDates.length > 31 || !skipDates.every(milkJobs.validDay))
                    return fail("Enter up to 31 valid skip dates in YYYY-MM-DD format.");
                const automatic = b.automatic === "on";
                const monthly = b.term === "monthly";
                if (monthly && !automatic) return fail("Monthly cashback requires automatic wallet payments.");
                const plan = { monthly, frequency: b.frequency, litres, start, paused: b.paused === "on", skipDates, automatic };
                if (automatic) {
                    const quote = req.app.locals.milkEnabled && await milkJobs.quote();
                    if (!quote || quote.id !== b.product || quote.ratePaise !== Number(b.ratePaise))
                        return fail("The milk offer changed. Review the current price and try again.");
                    plan.product = quote.id;
                    plan.ratePaise = quote.ratePaise;
                }
                member.milk = plan;
            }
            break;
        }
        case "wallet": {
            if (b.remove) member.methods.pull(field(b.remove));
            else {
                const value = field(b.last);
                if (!/^\d{4}$/.test(value) || !["Card", "UPI"].includes(b.kind)) return fail("Use only four digits for the payment reminder.");
                member.methods.addToSet(b.kind + " •••• " + value);
            }
            break;
        }
        case "support": {
            if (!ticketIssues.includes(b.issue) || !field(b.details)) return fail("Select an issue and describe it.");
            if (field(b.reference) && !await Order.exists({ reference: field(b.reference), account: member._id })) return fail("Ticket not sent. Choose one of your orders or leave the order unlinked.");
            const ticketId = await evidence.save(member, { reference: field(b.reference), issue: b.issue, details: field(b.details, 600), created: new Date(), resolved: false }, req.photo);
            return res.redirect(303, "/account/support?view=tickets&saved=1#ticket-" + ticketId);
        }
        case "staff": {
            const detail = req.query.detail;
            if (detail !== undefined) {
                if (typeof detail !== "string" || !/^[a-f0-9]{24}$/.test(detail)) return res.sendStatus(400);
                if (req.query.view === "payments") {
                    const source = await Order.findById(detail);
                    if (!source || !await Order.exists({ reference: field(b.reference),
                        ...(source.account ? { account: source.account } : { _id: source._id }) })) return res.sendStatus(403);
                } else if (req.query.view === "support" && detail !== b.report) return res.sendStatus(403);
                else if (req.query.view === "milk" && detail !== b.customer) return res.sendStatus(403);
            }
            if (b.action === "queue") {
                if (b.report || typeof b.orderId !== "string" || !/^[a-f0-9]{24}$/.test(b.orderId) ||
                    !["inventory", undefined].includes(req.query.view)) return res.sendStatus(400);
                const status = await staffOps.update(req, res);
                const params = new URLSearchParams({ view: "inventory" });
                if (Object.hasOwn(planner.filters, req.query.stock)) params.set("stock", req.query.stock);
                if (/^[a-f0-9]{24}$/.test(req.query.after)) params.set("after", req.query.after);
                if (status === 303) {
                    params.set("updated", b.orderId);
                    const anchor = b.status === "completed" ? "queue" : "order-" + b.orderId;
                    return res.redirect(303, "/account/staff?" + params + "#" + anchor);
                }
                res.locals.queueError = {
                    id: b.orderId,
                    message: status === 422 ? "Rider unchanged. Enter a different name or advance the order." :
                        status === 400 ? "Enter a rider name (up to 80 characters) before dispatch." :
                        "This order changed. Review the latest queue before trying again.",
                };
                return render(req, res.status(status));
            }
            const status = await staffOps.update(req, res);
            if (status !== 303) return res.status(status).send(status === 502 ? "Verify the refund in Razorpay before taking further action." :
                "Action unavailable. Check the latest order, stock, payment or delivery window.");
            if (req.query.view === "support") {
                const target = ["reopen", "reply"].includes(b.action) ? "#ticket-" + b.report : "";
                return res.redirect(303, "/account/staff?view=support&result=" + b.action + target);
            }
            const view = Object.hasOwn(req.app.locals.staffLinks, req.query.view) ? "&view=" + req.query.view : "";
            return res.redirect(303, "/account/staff?saved=1" + view + (detail ? "&detail=" + detail : ""));
        }
        default: return res.sendStatus(404);
        }
        await member.save();
        res.redirect(303, "/account/" + page + "?saved=1");
    } catch (err) {
        if (err instanceof LocationError) {
            if (page === "signup" && err.status === 422) return res.status(422).render("outside", { message: err.message });
            if (page === "location") return res.status(err.status).json({ error: err.message });
            return fail(err.message);
        }
        if (err.code === 11000) return fail("That email is already registered. Please log in.");
        if (err.name === "VersionError") return res.status(409).send("Account changed. Reload and try again.");
        next(err);
    }
});

function fieldPassword(value) {
    return typeof value === "string" ? value.slice(0, 128) : "";
}

async function updateAddress(member, body) {
    const place = member.addresses.find(address => address.id === body.id);
    if (place && body.action === "delete") place.deleteOne();
    else if (place && body.action === "default") {
        const places = member.addresses.filter(address => address !== place);
        member.addresses = [place, ...places];
    } else {
        const data = { ...await addressFrom(body), label: field(body.label, 30), gate: field(body.gate, 140) };
        if (!data.label) return "Enter a label and complete address.";
        if (place) place.set(data);
        else if (member.addresses.length < 10) member.addresses.push(data);
        else return "You can save up to 10 addresses.";
    }
    if (!member.addresses[0]?.area && member.milk.frequency) return "Keep a confirmed home address for your milk plan.";
    return null;
}

module.exports = { identify, router };
