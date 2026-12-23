const router = require("express").Router();
const crypto = require("node:crypto");
const scrypt = require("node:util").promisify(crypto.scrypt);
const Account = require("../models/account");
const Order = require("../models/order");
const MilkCashback = require("../models/milkCashback");
const milkJobs = require("../jobs/milk");
const Listing = require("../models/listing");

const { addressFrom, LocationError } = require("../utils/location");
const activeDelivery = member => ({
    account: member._id, fulfillment: { $in: ["delivery", "mixed"] },
    status: { $in: ["placed", "preparing", "out for delivery"] },
});

const cookie = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" };
const lifetime = 7 * 86400000;
const digest = token => crypto.createHash("sha256").update(token).digest("hex");
const field = (value, max = 100) => typeof value === "string" ? value.trim().slice(0, max) : "";

function sessionName(res) {
    return res.app.locals.demo ? "gavleeDemoSession" : "gavleeSession";
}

async function identify(req, res, next) {
    const token = req.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(sessionName(res) + "="))?.split("=")[1];
    res.locals.member = /^[a-f0-9]{64}$/.test(token) ? await Account.findOne({ session: digest(token), expires: { $gt: new Date() } }) : null;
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
        role, email, name: staff ? "Demo Manager" : profile?.name || "Demo Customer",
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
    return res.redirect(303, staff ? "/account/staff" : "/home");
}

const Challenge = require("../models/emailChallenge");
const mail = require("../utils/mail");
const verificationLifetime = 10 * 60000;

async function challenge(user, res, fail) {
    const secret = crypto.randomBytes(32).toString("hex");
    const code = crypto.randomInt(100000, 1000000).toString();
    const browser = digest(secret);
    const now = Date.now();
    try {
        await Challenge.replaceOne({
            _id: user.email, sent: { $lte: new Date(now - 60000) },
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

async function verify(req, res, fail) {
    const secret = req.headers.cookie?.match(/(?:^|;\s*)gavleeVerify=([a-f0-9]{64})(?:;|$)/)?.[1];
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
    return res.redirect(303, user.isStaff ? "/account/staff" : "/account/orders");
}

const pages = {
    verify: "Verify your email",
    login: "Log In", signup: "Create Account", track: "Track Delivery",
    orders: "My Orders", milk: "Milk Subscriptions", addresses: "Saved Addresses",
    wallet: "Gavlee Wallet / Payments", profile: "Edit Profile", support: "Help & Support",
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
    if (!["login", "signup", "verify"].includes(page) && !res.locals.member) return res.redirect("/account/login");
    if (req.app.locals.demo && page === "verify") return res.sendStatus(403);
    if (page === "track" && !res.locals.canTrack) return res.redirect("/account/orders");
    if (page === "staff" && !res.locals.member.isStaff) return res.sendStatus(403);
    if (req.method === "POST") {
        if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return res.sendStatus(403);
        if (req.headers.origin && URL.parse(req.headers.origin)?.host !== req.get("host")) return res.sendStatus(403);
    }
    next();
});

async function render(req, res, message = "") {
    const { page } = req.params;
    const { member } = res.locals;
    if (!Object.hasOwn(pages, page)) return res.sendStatus(404);
    const orders = page === "track" ? await Order.find(activeDelivery(member)).sort("-createdAt")
        : page === "orders" ? await Order.find({ account: member._id }).sort("-createdAt")
        : page === "wallet" ? await Order.find({ account: member._id, paymentMethod: "wallet" }).sort("-milkDay").limit(10)
        : page === "staff" ? await Order.find({ status: { $in: ["placed", "preparing", "out for delivery", "ready for pickup"] } }).sort("createdAt") : [];
    const customers = page === "staff" ? await Account.find({
        $or: [{ "milk.frequency": { $exists: true } }, { "reports.resolved": false }],
    }).select("name email phone addresses milk milkRun reports") : [];
    const milkQuote = page === "milk" && req.app.locals.milkEnabled ? await milkJobs.quote() : null;
    const credits = page === "wallet" ? await MilkCashback.find({ account: member._id }).sort("-month").limit(12) : [];
    const inventory = page === "staff" ? require("../utils/catalog").alerts() : null;
    res.render("account", { inventory, page, title: res.locals.loginTitle || pages[page], message, orders, customers, milkQuote, credits });
}
router.get("/staff/alerts", (req, res) => {
    res.render("includes/stockAlerts", { inventory: require("../utils/catalog").alerts() });
});
router.get("/:page", (req, res) => render(req, res, req.query.saved === "1" ? "Changes saved." : ""));

router.post("/reorder", async (req, res) => {
    const order = await Order.findOne({ account: res.locals.member._id, reference: field(req.body.reference) });
    if (!order) return res.sendStatus(404);
    if (order.milkDay) return res.status(409).json({ error: "Manage morning deliveries under Milk Subscriptions." });
    const products = await Listing.find({ _id: { $in: order.items.map(item => item.listing) } });
    const cart = [];
    for (const item of order.items) {
        const product = products.find(p => p._id.equals(item.listing));
        const option = item.flavour && product?.getFlavourOptions().find(o => o.name === item.flavour);
        const price = Number(item.flavour ? option?.price : product?.price);
        if (!product || !Number.isFinite(price)) return res.status(409).json({ error: item.title + " is no longer available." });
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
            return res.redirect(303, "/home");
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
            if (!name) return fail("Enter your name.");
            member.name = name;
            member.phone = field(b.phone, 20);
            member.sms = b.sms === "on";
            member.whatsapp = b.whatsapp === "on";
            if (password && req.app.locals.demo) return fail("Password changes are disabled in the demo.");
            if (password) {
                const current = await Account.findById(member._id).select("+passwordHash");
                if (!validPassword || !await matches(current, fieldPassword(b.current))) return fail("Check your current password and use 10–128 characters for the new password.");
                member.passwordHash = await passwordHash(password);
                await signIn(member, res);
                return res.redirect(303, "/account/profile?saved=1");
            }
            break;
        }
        case "addresses": {
            const place = member.addresses.find(p => p.id === b.id);
            if (place && b.action === "delete") place.deleteOne();
            else if (place && b.action === "default") {
                const places = member.addresses.filter(p => p !== place);
                member.addresses = [place, ...places];
            } else {
                const data = { ...await addressFrom(b), label: field(b.label, 30), gate: field(b.gate, 140) };
                if (!data.label) return fail("Enter a label and complete address.");
                if (place) place.set(data);
                else if (member.addresses.length < 10) member.addresses.push(data);
                else return fail("You can save up to 10 addresses.");
            }
            if (!member.addresses[0]?.area && member.milk.frequency) return fail("Keep a confirmed home address for your milk plan.");
            break;
        }
        case "milk": {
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
        case "support":
            if (!["Missed delivery", "Spoiled milk", "Other"].includes(b.issue) || !field(b.details)) return fail("Select an issue and describe it.");
            member.reports.push({ issue: b.issue, details: field(b.details, 600), created: new Date(), resolved: false });
            break;
        case "staff":
            if (b.report) {
                await Account.updateOne({ "reports._id": field(b.report) }, { $set: { "reports.$.resolved": true } });
            } else {
                if (!["preparing", "out for delivery", "ready for pickup", "completed"].includes(b.status)) return fail("Choose a valid order status.");
                await Order.updateOne({ reference: field(b.reference), status: { $nin: ["pending", "completed"] } }, { status: b.status });
            }
            return res.redirect(303, "/account/staff?saved=1");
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
module.exports = { identify, router };
