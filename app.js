const validate = require("./utils/validation");
const express = require("express");
const app = express();
const mongoose = require("mongoose");
const { databaseUri, databaseUriSource, databaseName: liveDatabase } = require("./database-config.js");
const Listing = require("./models/listing.js");
const { data: seedListings } = require("./init/data.js");
const Order = require("./models/order.js");
const Account = require("./models/account");
const path = require("path");
const methodOverride = require("method-override");
const ejsMate = require("ejs-mate");
const crypto = require("crypto");
const { createCheckout, releaseStock, commitStock, StockError } = require("./utils/inventory");
const catalog = require("./utils/catalog");
app.locals.availableStock = catalog.available;
const DELIVERY_FEE = 80;
const { taxPaise, gstPercent } = require("./utils/discounts");
app.locals.gstPercent = gstPercent;
const razorpay = require("./routes/razorpay");

let mongoConnection;
const production = process.env.NODE_ENV === "production";

const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const morgan = require("morgan");

if (process.env.RAILWAY_ENVIRONMENT_ID) app.set("trust proxy", 1);
app.use(helmet({
    // Existing checkout and map templates depend on inline scripts and external resources.
    contentSecurityPolicy: false,
    referrerPolicy: { policy: "same-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    strictTransportSecurity: production,
}));
require("./utils/metrics").install(app);
if (production) app.use(morgan((tokens, req, res) => JSON.stringify({
    method: tokens.method(req, res), status: tokens.status(req, res),
    durationMs: Number(tokens["response-time"](req, res)),
})));
app.post(["/account/forgot", "/account/reset"], rateLimit({ windowMs: 60000, limit: 6 }));
app.post("/account/verify", rateLimit({ windowMs: 60000, limit: 20 }));
app.post(["/account/login", "/account/signup", "/account/profile", "/account/track"], rateLimit({
    windowMs: 60_000,
    limit: 15,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: "Please try again in a minute.",
}));

// A resolved initial connection promise outlives a network interruption.
// Block reads until a fresh snapshot completes, retrying on refresh failure.
let refresh;
mongoose.connection.on("reconnected", () => {
    const state = {};
    refresh = async () => {
        state.snapshot ??= catalog.rebuild().catch(error => {
            state.snapshot = null;
            throw error;
        });
        await state.snapshot;
    };
});
async function connectToDatabase() {
    // Share the connection attempt across requests and clear it on failure so a later request can retry.
    mongoConnection ??= mongoose.connect(databaseUri(), {
        dbName: databaseName,
        serverSelectionTimeoutMS: 5000,
    }).then(async () => {
        const topology = await mongoose.connection.db.admin().command({ hello: 1 });
        app.locals.transactions = Boolean(topology.setName || topology.msg === "isdbgrid");
        if (demo && !await Listing.exists({})) {
            await Listing.bulkWrite(seedListings.map((product, index) => ({
                updateOne: {
                    filter: { _id: new mongoose.Types.ObjectId((index + 1).toString(16).padStart(24, "0")) },
                    update: { $setOnInsert: { ...product, stock: 30, storePickup: true } },
                    upsert: true,
                },
            })));
        }
        if (demo) await require("./utils/storeFixtures").seedCustomers();
        await catalog.rebuild();
        console.log("MongoDB connected. Connection source:", databaseUriSource(),
            "Transaction support:", app.locals.transactions);
    }).catch(error => {
        mongoConnection = undefined;
        throw error;
    });
    await mongoConnection;
    if (mongoose.connection.readyState !== 1)
        throw Object.assign(new Error("MongoDB reconnecting"), { name: "MongoNotConnectedError" });
    while (refresh) {
        const current = refresh;
        await current();
        if (refresh === current) refresh = null;
    }
}

async function requireDatabase(req, res, next) {
    try {
        await connectToDatabase();
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
        res.set("Retry-After", "5");
        if (req.originalUrl.startsWith("/orders") || req.originalUrl.startsWith("/api/"))
            return res.status(503).json({ error: "Store temporarily unavailable. Please retry shortly." });
        return res.status(503).send("The database is temporarily unavailable.");
    }
    next();
}

function parseFlavourOptions(options) {
    if (!options) return [];
    // Form submissions can contain a single flavour option or multiple rows.
    const entries = Array.isArray(options) ? options : [options];
    return entries
        .map(option => ({
            name: String(option.name || "").trim(),
            price: Number(option.price),
        }))
        .filter(option => option.name && Number.isFinite(option.price) && option.price >= 0);
}

const localEnv = path.join(__dirname, ".env.local");
if (require("node:fs").existsSync(localEnv)) process.loadEnvFile(localEnv);
const mode = process.env.AUTH_MODE || "demo";
if (!["live", "demo"].includes(mode)) throw new Error("AUTH_MODE must be demo or live");
const demo = app.locals.demo = mode === "demo";
const databaseName = demo ? liveDatabase + "_demo" : liveDatabase;
const workforce = require("./routes/workforce");
app.locals.manageSections = workforce.sections;
app.locals.preview = false;
app.locals.transactions = false;
app.locals.milkEnabled = false;
app.locals.staffLinks = {
    milk: "Milk Subscriptions",
    inventory: "Inventory & Batches", payments: "Payments & Refunds", support: "Support Tickets",
};
app.locals.deliveryFee = DELIVERY_FEE;
app.locals.storeLocation = { name: "Gavlee Store", area: "Shivajinagar", city: "Pune" };
app.locals.mapsBrowserKey = process.env.GOOGLE_MAPS_BROWSER_KEY?.trim() || "";
app.locals.mapsMapId = process.env.GOOGLE_MAPS_MAP_ID?.trim() || "DEMO_MAP_ID";
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
// Verify the exact bytes before any form or JSON middleware can transform them.
app.post(["/api/webhooks/razorpay", "/webhooks/razorpay"],
    (req, res, next) => demo ? res.sendStatus(404) : next(),
    express.raw({ type: "application/json", limit: "1mb", inflate: false }),
    razorpay.webhook(connectToDatabase, finishDrop)
);
app.use(express.urlencoded({ extended: true, limit: "4mb" }));
app.use(express.json({ limit: "3mb" }));
// Product forms submit POST and use this query parameter to request PUT or DELETE.
app.use(methodOverride("_method"));
app.engine('ejs', ejsMate);
// Direct launches such as nodemon app.js may not load .env.
function localPortrait() {
    try {
        return require("node:fs").readFileSync(path.join(__dirname, "private-portrait", "display.jpg"), "base64");
    } catch (error) {
        if (error.code !== "ENOENT") console.warn("Could not read the local inventor portrait.");
        return "";
    }
}
const portraitFallback = process.env.INVENTOR_PHOTO_BASE64?.trim() ? "" : localPortrait();
app.get("/inventor", (req, res, next) => {
    const photo = process.env.INVENTOR_PHOTO_BASE64?.trim() || portraitFallback;
    res.locals.inventorPhoto = photo.length <= 65536 && /^\/9j\/[A-Za-z0-9+/]+=*$/u.test(photo)
        ? photo : "";
    res.set("Cache-Control", "private, no-store");
    next();
});
// Paths such as /images/milk.jpeg map to files under public/.
app.use(express.static(path.join(__dirname, "public")));
app.use("/leaflet", express.static(path.join(__dirname, "node_modules/leaflet/dist")));
app.get("/ready", (req, res) => {
    const connected = mongoose.connection.readyState === 1;
    const disabledReason = app.locals.milkEnabled ? null :
        demo ? "AUTH_MODE=demo" :
            process.env.MILK_SCHEDULER === "off" ? "MILK_SCHEDULER=off" :
                !connected ? "MongoDB topology has not been checked yet" :
                    "MongoDB topology does not support transactions";
    res.status(demo || connected ? 200 : 503).json({
        mode, databaseConnected: connected, transactionSupport: app.locals.transactions,
        milkSchedulerEnabled: app.locals.milkEnabled, milkSchedulerDisabledReason: disabledReason,
    });
});
app.get("/health", (req, res) => {
    const connected = mongoose.connection.readyState === 1;
    res.status(connected ? 200 : 503).json({ status: connected ? "ok" : "database unavailable" });
});
// Catalog, account and order routes need MongoDB even for guest requests.
const { outside, resolveLocation, checkoutAddress, formatAddress, LocationError } = require("./utils/location");
const accounts = require("./routes/account");
app.get(["/account/login", "/account/signup"], (req, res, next) => {
    const signup = req.path === "/account/signup";
    if (signup && !demo) return next();
    const role = !signup && req.query.role === "staff" ? "staff" : "customer";
    const title = signup ? "Create Customer Account" : "Login";
    if (!demo) {
        res.locals.loginTitle = title;
        return next();
    }
    res.set("Cache-Control", "private, no-store").render("demoLogin", { role, title, signup, visitor: signup ? crypto.randomUUID() : null });
});
app.get("/account/addresses", (req, res) => res.redirect("/account/profile#profile-addresses"));
app.post("/account/:page", validate.account);
if (demo) {
    const preview = require("./routes/preview");
    let retryAt = 0;
    app.use(async (req, res, next) => {
        if (Date.now() >= retryAt) {
            try {
                await connectToDatabase();
                return next();
            } catch {
                retryAt = Date.now() + 30000;
                console.warn("Demo database unavailable. Serving sample products in read-only mode.");
            }
        }
        return preview(req, res, next);
    });
} else {
    app.use(["/listings", "/orders", "/account", "/api/products", "/cart", "/home", "/manage", "/team"], requireDatabase);
}
// Serve suggestions before session middleware, including for signed-in users.
app.get("/api/products/suggest", (req, res) => {
    const q = req.query.q;
    res.set("Cache-Control", "no-store").json(typeof q === "string" && q.length <= 100 ? catalog.search(q) : []);
});
app.get("/api/products/stock", (req, res) => {
    const ids = req.query.ids;
    if (ids !== undefined && (typeof ids !== "string" || !/^[a-f0-9]{24}(,[a-f0-9]{24}){0,99}$/.test(ids)))
        return res.sendStatus(400);
    res.set("Cache-Control", "no-store").json(catalog.stockLevels(ids?.split(",")));
});
app.get("/api/products/:id", async (req, res) => {
    const id = req.params.id.toLowerCase();
    if (!mongoose.isObjectIdOrHexString(id)) return res.sendStatus(404);
    const product = await catalog.cached(id, () => Listing.findById(id));
    if (!product || product.hidden) return res.sendStatus(404);
    res.set("Cache-Control", "no-store").json({
        id, title: product.title, price: product.price, image: product.image,
        available: catalog.available(product), storePickup: product.storePickup,
        options: product.getFlavourOptions().map(({ name, price }) => ({ name, price })),
    });
});
app.use("/team", workforce.team);
app.use(accounts.identify);
app.use((req, res, next) => {
    res.locals.manager = Boolean(res.locals.member?.isStaff);
    next();
});
function testCheckout(member) {
    return Boolean(member && !member.isStaff && process.env.RAZORPAY_KEY_ID?.startsWith("rzp_test_") && process.env.RAZORPAY_KEY_SECRET);
}
app.use((req, res, next) => {
    res.locals.cartOnline = demo ? testCheckout(res.locals.member) : Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
    next();
});
if (demo) {
    app.post("/orders/razorpay/verify", (req, res, next) => res.locals.cartOnline ? next() : res.sendStatus(404));
    app.post("/orders", (req, res, next) => req.body?.paymentMethod === "online" && !res.locals.cartOnline
        ? res.status(403).json({ error: "Online payments are unavailable." }) : next());
}
app.use(workforce.observe);
app.use("/manage", workforce.router);
app.use("/account", accounts.router);

app.get("/", (req, res) => res.render("listings/intro.ejs"));
app.get("/home", (req, res) => res.render("listings/home"));
app.get("/inventor", (req, res) => res.render("listings/inventor.ejs"));
app.get(["/privacy", "/terms"], (req, res) => res.render("storeInfo", { privacy: req.path === "/privacy" }));
app.get("/cart", (req, res) => res.locals.manager ? res.redirect("/home") : res.render("listings/cart.ejs", { deliveryFee: DELIVERY_FEE }));
// Check the current catalog so an old cart still shows the right pickup options.
app.post("/cart/pickup-availability", validate.pickup, requireDatabase, async (req, res, next) => {
    try {
        const { ids } = req.body || {};
        if (!Array.isArray(ids)) return res.sendStatus(400);
        const validIds = ids.filter(id => typeof id === "string" && mongoose.isObjectIdOrHexString(id));
        if (req.body.includePrices === true) {
            const products = await Listing.find({ _id: { $in: validIds }, hidden: { $ne: true } });
            return res.json(products.map(product => ({
                id: product.id, price: product.price, available: Math.floor(catalog.available(product)), pickup: product.storePickup === true,
                options: product.getFlavourOptions().map(({ name, price }) => ({ name, price })),
            })));
        }
        const listings = await Listing.find({ _id: { $in: validIds }, storePickup: true, hidden: { $ne: true } }).select("_id").lean();
        res.json(listings.map(listing => String(listing._id)));
    } catch (error) { next(error); }
});
app.get("/outside-delivery-area", (req, res) => res.render("outside", { message: outside }));
app.post("/locations", validate.location, async (req, res) => {
    res.json(await resolveLocation(req.body?.location));
});
app.post("/cart/address", validate.address, async (req, res) => {
    const place = await checkoutAddress(req.body || {}, res.locals.member);
    res.json({ address: formatAddress(place) });
});
// Only clear the temporary address that was active when this order was submitted.
async function finishDrop(order) {
    if (!order.temporaryDrop) return;
    await Account.updateOne(
        { _id: order.account, "drop._id": order.temporaryDrop }, { $unset: { drop: 1 } }
    ).catch(error => console.error("Could not clear the temporary address", error.message));
}
function checkoutResponse(res, order, status = 200) {
    const { reference, total, fulfillment, customer, razorpayOrderId } = order;
    if (order.status === "expired" || order.status === "payment-review") {
        const expired = order.status === "expired";
        return res.status(409).json({ expired, error: expired
            ? "Reservation expired. Check your payment history before submitting a new order."
            : "Payment received after expiry. Contact support with " + reference + " before ordering again." });
    }
    if (order.status === "pending") {
        if (!razorpayOrderId) {
            return res.set("Retry-After", "3").status(409).json({
                error: "Checkout is pending. Retry this checkout shortly. If it persists, contact support with " + reference,
            });
        }
        return res.status(status).json({ online: true, keyId: process.env.RAZORPAY_KEY_ID, razorpayOrderId, reference, total, customer });
    }
    return res.status(status).json({ reference, total, fulfillment, discountPaise: order.discountPaise });
}

app.post("/orders", validate.order, async (req, res, next) => {
    try {
        const { items, fulfillment: defaultFulfillment, paymentMethod } = req.body || {};
        if (!Array.isArray(items) || !items.length || items.length > 50) return res.status(400).json({ error: "Your cart is empty or too large." });
        const { member } = res.locals;
        const key = req.get("Idempotency-Key");
        if ((paymentMethod === "online" || key !== undefined) && !/^[a-zA-Z0-9_-]{16,128}$/.test(key || "")) {
            return res.status(400).json({ error: "Supply a valid Idempotency-Key for checkout." });
        }
        const digest = value => crypto.createHash("sha256").update(value).digest("hex");
        const checkoutKey = key && digest(key);
        const checkoutHash = key && digest(JSON.stringify([member?._id, req.body]));
        function replay(existing) {
            if (existing.checkoutHash !== checkoutHash) {
                return res.status(409).json({ error: "This checkout key belongs to a different request." });
            }
            return checkoutResponse(res, existing);
        }
        await Order.init();
        if (checkoutKey) {
            const existing = await Order.findOne({ checkoutKey });
            if (existing) return replay(existing);
        }
        const customerName = member?.name || "Gavlee customer";
        const customerPhone = member?.phone || "";
        const customerEmail = member?.email || "";

        // Recalculate item prices from the catalog because the cart is stored in the browser.
        let subtotal = 0;
        const orderItems = [];
        const products = await Listing.find({ hidden: { $ne: true }, _id: { $in: items.map(item => item.id) } });
        const byId = new Map(products.map(product => [product.id, product]));
        for (const item of items) {
            // Older carts sent one fulfillment choice for the whole order.
            const itemFulfillment = item?.fulfillment ?? defaultFulfillment;
            if (!item || !["delivery", "pickup"].includes(itemFulfillment)) return res.status(400).json({ error: "Choose delivery or store pickup for each item." });
            const quantity = Number(item.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return res.status(400).json({ error: "Check the quantity for each item." });
            const listing = byId.get(item.id.toLowerCase());
            if (!listing) return res.status(400).json({ error: "A product in your cart is no longer available." });
            if (itemFulfillment === "pickup" && listing.storePickup !== true) return res.status(400).json({ error: `${listing.title} is available for delivery only.` });
            const flavour = String(item.flavour || "").trim().slice(0, 80);
            let unitPrice = Number(listing.price);
            if (flavour) {
                const option = listing.getFlavourOptions().find(entry => entry.name === flavour);
                if (!option) return res.status(400).json({ error: "A selected product option is no longer available." });
                unitPrice = Number(option.price);
            }
            if (!Number.isFinite(unitPrice) || unitPrice < 0) return res.status(400).json({ error: "A product has an invalid price." });
            subtotal += unitPrice * quantity;
            orderItems.push({ listing: listing._id, title: listing.title, image: listing.image, flavour, quantity, unitPrice, fulfillment: itemFulfillment });
        }
        subtotal = Math.round(subtotal * 100) / 100;
        const gst = taxPaise(Math.round(subtotal * 100)) / 100;
        // Any delivery item means the order needs an address and one delivery fee.
        const hasDelivery = orderItems.some(item => item.fulfillment === "delivery");
        const hasPickup = orderItems.some(item => item.fulfillment === "pickup");
        const fulfillment = hasDelivery && hasPickup ? "mixed" : hasDelivery ? "delivery" : "pickup";
        const paymentMethods = hasDelivery ? ["cod", "online"] : ["pay-at-store", "online"];
        if (!paymentMethods.includes(paymentMethod)) return res.status(400).json({ error: "Choose a payment method." });
        const place = hasDelivery ? await checkoutAddress(req.body, member) : null;
        const deliveryAddress = formatAddress(place);
        const shipping = hasDelivery ? DELIVERY_FEE : 0;
        const keyId = process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET;
        if (paymentMethod === "online" && (!keyId || !keySecret)) {
            return res.status(503).json({ error: "Online payment is not ready yet." });
        }
        const total = Math.round((subtotal + gst + shipping) * 100) / 100;
        // Only the winner of the unique insert may contact Razorpay.
        let order;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                order = await createCheckout({
                    account: member?._id, checkoutKey, checkoutHash, items: orderItems,
                    reference: `REF${crypto.randomBytes(8).toString("hex").toUpperCase()}`,
                    customer: { name: customerName, phone: customerPhone, email: customerEmail },
                    fulfillment, address: deliveryAddress,
                    temporaryDrop: hasDelivery && req.body.destination === "drop" ? member?.drop?._id : undefined,
                    deliveryPoint: place ? { lat: place.lat, lng: place.lng } : undefined,
                    paymentMethod, subtotal, gst, shipping, total,
                    status: "pending",
                }, app.locals.transactions);
                break;
            } catch (error) {
                if (error instanceof StockError && checkoutKey) {
                    const existing = await Order.findOne({ checkoutKey });
                    if (existing) return replay(existing);
                }
                if (error.code !== 11000) throw error;
                if (error.keyPattern?.checkoutKey) {
                    const existing = await Order.findOne({ checkoutKey });
                    if (existing) return replay(existing);
                    return res.status(409).json({ error: "Checkout was interrupted. Please retry." });
                }
                if (!error.keyPattern?.reference || attempt === 2) throw error;
            }
        }
        if (paymentMethod === "online") {
            const { reference } = order;
            if (order.reservationUntil) {
                const claimed = await Order.updateOne({ _id: order._id, status: "pending", providerStarted: false },
                    { $set: { providerStarted: true } });
                if (!claimed.modifiedCount) return res.status(409).json({ error: "Reservation is no longer active." });
            }
            // Never repeat an ambiguous upstream request after a timeout.
            let rejected = false;
            try {
                const response = await fetch("https://api.razorpay.com/v1/orders", {
                    method: "POST", signal: AbortSignal.timeout(15000),
                    headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`, "Content-Type": "application/json" },
                    body: JSON.stringify({ amount: Math.round(order.total * 100), currency: "INR", receipt: reference, notes: { gavlee_reference: reference } }),
                });
                rejected = [400, 401, 403, 422].includes(response.status);
                if (!rejected) {
                    const provider = await response.json();
                    if (!response.ok || typeof provider.id !== "string" || !/^order_[A-Za-z0-9]+$/.test(provider.id) ||
                        provider.amount !== Math.round(order.total * 100) || provider.currency !== "INR" ||
                        provider.receipt !== reference) {
                        throw new Error("Razorpay order creation failed with HTTP " + response.status);
                    }
                    order.razorpayOrderId = provider.id;
                    await order.save();
                }
            } catch (error) {
                console.error("Check Razorpay receipt", reference, error.message);
                await commitStock(order);
                return res.status(502).json({ error: "Could not confirm payment setup. Contact support with " + reference });
            }
            if (rejected) {
                await releaseStock(order);
                return res.status(502).json({ error: "Payment setup was rejected. Please retry later." });
            }
            await commitStock(order);
        }
        if (paymentMethod !== "online") await finishDrop(order);
        return checkoutResponse(res, order, 201);
    } catch (error) { next(error); }
});
// Verify the checkout signature and confirm capture with Razorpay before placing the order.
app.post("/orders/razorpay/verify", validate.payment, async (req, res, next) => {
    try {
        const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body || {};
        const secret = process.env.RAZORPAY_KEY_SECRET;
        if (!process.env.RAZORPAY_KEY_ID || !secret || typeof razorpayOrderId !== "string" || !razorpayOrderId || typeof razorpayPaymentId !== "string" || !razorpayPaymentId || !razorpaySignature) return res.status(400).json({ error: "Payment details are incomplete." });
        if (!razorpay.validSignature(`${razorpayOrderId}|${razorpayPaymentId}`, razorpaySignature, secret)) {
            return res.status(400).json({ error: "Payment verification failed." });
        }
        await Order.init();
        const order = await Order.findOne({ razorpayOrderId, paymentMethod: "online" });
        if (!order || (demo && !order.account?.equals(res.locals.member._id))) return res.status(404).json({ error: "The pending order could not be found." });
        const keyId = process.env.RAZORPAY_KEY_ID;
        const paymentResponse = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
            signal: AbortSignal.timeout(10000),
            headers: { "Authorization": `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` },
        });
        const payment = await paymentResponse.json();
        if (!paymentResponse.ok || payment.id !== razorpayPaymentId || payment.order_id !== razorpayOrderId || payment.status !== "captured" || payment.amount !== Math.round(order.total * 100) || payment.currency !== "INR") return res.status(400).json({ error: "Payment is not confirmed as captured yet." });
        const result = await razorpay.confirmCapture(order, razorpayPaymentId);
        if (result === "review") return res.status(409).json({error: "Payment received after expiry. Contact support with " + order.reference});
        if (result === "conflict") return res.status(409).json({ error: "Payment does not match this order." });
        await commitStock(order);
        await finishDrop(order);
        res.json({ reference: order.reference, total: order.total, fulfillment: order.fulfillment, discountPaise: order.discountPaise });
    } catch (error) { next(error); }
});

// Product catalog and management
const catalogPositions = new Map(
    seedListings.map(({ title }, index) => [title.trim().toUpperCase(), index])
);

function catalogPosition(listing) {
    return catalogPositions.get(listing.title?.trim().toUpperCase()) ?? seedListings.length;
}

app.get("/listings", async (req, res) => {
    const after = req.query.after;
    if (after !== undefined && !mongoose.isObjectIdOrHexString(after)) return res.sendStatus(400);
    const load = async () => {
        const rows = await Listing.find({ ...(after ? { _id: { $gt: after } } : {}), ...(!res.locals.manager ? { hidden: { $ne: true } } : {}) }).sort({ _id: 1 }).limit(49);
        const nextPage = rows.length === 49 ? rows[47].id : null;
        const allListings = rows.slice(0, 48).sort((a, b) => catalogPosition(a) - catalogPosition(b));
        return { allListings, nextPage };
    };
    res.render("./listings/index.ejs", after || res.locals.manager ? await load() : await catalog.cached("all", load));
});

// Register the fixed path before the parameterized product detail route.
function requireManager(req, res, next) {
    if (!res.locals.member?.isStaff) return res.sendStatus(403);
    next();
}

app.get("/listings/new", requireManager, (req, res) => {
    res.render("listings/new.ejs");
});

app.get("/listings/:id", async (req, res) => {
    let { id } = req.params;
    if (!mongoose.isObjectIdOrHexString(id)) return res.sendStatus(404);
    const listing = await catalog.cached(id.toLowerCase(), () => Listing.findById(id));
    if (!listing || (listing.hidden && !res.locals.manager)) return res.sendStatus(404);
    res.render("listings/show.ejs", { listing });
});

// Keep inventory and MongoDB update operators out of general product edits.
function productFields(input) {
    const fields = ["title", "description", "image", "price", "Nutrients", "bestBefore", "hasFlavours", "flavourOptions", "storePickup"];
    return Object.fromEntries(fields.filter(field => Object.hasOwn(input, field)).map(field => [field, input[field]]));
}

app.post("/listings/:id/visibility", requireManager, async (req, res) => {
    if (!require("./utils/accountOrigin")(req)) return res.sendStatus(403);
    if (!mongoose.isObjectIdOrHexString(req.params.id) || !["hide", "show"].includes(req.body.action)) return res.sendStatus(400);
    const result = await Listing.updateOne({ _id: req.params.id }, { $set: { hidden: req.body.action === "hide" }, $inc: { __v: 1 } });
    if (!result.matchedCount) return res.sendStatus(404);
    await catalog.rebuild();
    res.redirect(303, "/listings");
});

app.post("/listings/:id/batches", requireManager, validate.batch, async (req, res) => {
    const { id } = req.params;
    const product = await Listing.findById(id);
    if (!product) return res.sendStatus(404);
    const { action, expiry, code, units } = req.body;
    const quantity = Number(units);
    const discountPercent = Number(req.body.discountPercent ?? 0);
    if (!Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 50)
        return res.status(400).send("Use a whole discount percentage from 0 to 50.");
    let change;
    if (action === "discount") {
        if (!require("./utils/accountOrigin")(req)) return res.sendStatus(403);
        const batch = product.batches.id(req.body.batch);
        if (!batch || batch.expiresAt <= new Date() || batch.expiresAt - Date.now() > 48 * 3600000) return res.sendStatus(400);
        change = { $set: { ["batches." + product.batches.indexOf(batch) + ".discountPercent"]: discountPercent }, $inc: { __v: 1 } };
    } else if (action === "discard") {
        const batch = product.batches.id(req.body.batch);
        if (!batch || batch.expiresAt > new Date()) return res.sendStatus(400);
        change = { $pull: { batches: { _id: batch._id } }, $inc: { stock: -batch.units, discarded: batch.units, __v: 1 } };
    } else {
        // The printed date is the final usable day in India.
        const end = new Date(expiry + "T23:59:59.999+05:30");
        if (!["restock", "label"].includes(action) || !require("./jobs/milk").validDay(expiry) ||
            end <= new Date() || !Number.isSafeInteger(quantity * 2) || quantity <= 0 ||
            typeof code !== "string" || !code.trim() || code.length > 50)
            return res.status(400).send("Enter a batch code, a positive quantity and a valid expiry date.");
        if (product.batches.some(batch => batch.code === code.trim()))
            return res.status(409).send("This batch code is already in use.");
        const undated = product.stock - product.batches.reduce((sum, b) => sum + b.units, 0);
        if (action === "label" && quantity > undated) return res.status(409).send("Insufficient undated stock.");
        change = {
            $push: { batches: { code: code.trim(), expiresAt: end, units: quantity, discountPercent } },
            $inc: { stock: action === "restock" ? quantity : 0, __v: 1 },
        };
    }
    const result = await Listing.updateOne({ _id: id, __v: product.__v ?? null, "stockHolds.0": { $exists: false } }, change);
    if (!result.modifiedCount) return res.status(409).send("Stock changed. Reload before adjusting batches.");
    await catalog.stockChanged(id);
    res.redirect(303, `/listings/${id}/edit?updated=${action}#batches`);
});

app.post("/listings/:id/stock", requireManager, validate.stock, async (req, res) => {
    const { stock, previous } = req.body || {};
    const valid = value => /^\d+(\.5)?$/.test(String(value)) && Number.isSafeInteger(Number(value) * 2);
    if (!valid(stock) || !valid(previous)) return res.status(400).send("Use non-negative quantities in steps of 0.5.");
    const expected = Number(previous);
    const product = await Listing.findById(req.params.id);
    if (!product) return res.sendStatus(404);
    if (Number(stock) < product.batches.reduce((sum, b) => sum + b.units, 0))
        return res.status(409).send("The total cannot be below the quantity in dated batches.");
    const result = await Listing.updateOne({
        _id: req.params.id, __v: product.__v ?? null,
        stock: expected === 0 ? { $in: [0, null] } : expected,
        "stockHolds.0": { $exists: false },
    }, { $set: { stock: Number(stock) }, $inc: { __v: 1 } });
    if (!result.matchedCount) return res.status(409).send("Stock changed. Reload the product before adjusting it.");
    await catalog.stockChanged(req.params.id);
    res.redirect(303, `/listings/${req.params.id}/edit?updated=stock#stock-level`);
});

app.post("/listings", requireManager, validate.product, async (req, res) => {
    const listingData = productFields(req.body.listing || {});
    if (listingData.storePickup !== undefined) listingData.storePickup = listingData.storePickup === "true" || listingData.storePickup === true;
    listingData.hasFlavours = listingData.hasFlavours === "true";
    if (listingData.image && !/^https?:\/\//i.test(listingData.image)) {
        listingData.image = listingData.image.replace(/^public\//, "");
        if (!listingData.image.startsWith("/")) listingData.image = `/${listingData.image}`;
    }
    listingData.flavourOptions = listingData.hasFlavours ? parseFlavourOptions(listingData.flavourOptions) : [];
    listingData.flavours = listingData.flavourOptions.map(option => option.name);
    if (listingData.flavourOptions.length) listingData.price = String(listingData.flavourOptions[0].price);
    if (req.body.listing?.stock !== undefined) {
        const stock = Number(req.body.listing.stock);
        if (!Number.isSafeInteger(stock * 2) || stock < 0) return res.status(400).send("Use non-negative quantities in steps of 0.5.");
        listingData.stock = stock;
    }
    const newListing = new Listing(listingData);
    await newListing.save();
    await catalog.rebuild();
    res.redirect("/listings");
});

app.get("/listings/:id/edit", requireManager, async (req, res) => {
    let { id } = req.params;
    const listing = await Listing.findById(id).select("+stockHolds");
    if (!listing) return res.sendStatus(404);
    const metrics = await require("./utils/planning").details(listing, require("./routes/staff").active);
    const notices = new Map([
        ["stock", "Stock level saved."], ["restock", "New batch added to stock."],
        ["discount", "Batch discount saved."], ["discard", "Expired batch discarded."],
        ["label", "Expiry date assigned to existing stock."],
    ]);
    res.render("listings/edit.ejs", { listing, metrics, notice: notices.get(req.query.updated) });
});

app.put("/listings/:id", requireManager, validate.product, async (req, res) => {
    let { id } = req.params;
    const listingData = productFields(req.body.listing || {});
    if (listingData.storePickup !== undefined) listingData.storePickup = listingData.storePickup === "true" || listingData.storePickup === true;
    listingData.hasFlavours = listingData.hasFlavours === "true";
    if (listingData.image && !/^https?:\/\//i.test(listingData.image)) {
        listingData.image = listingData.image.replace(/^public\//, "");
        if (!listingData.image.startsWith("/")) listingData.image = `/${listingData.image}`;
    }
    listingData.flavourOptions = listingData.hasFlavours ? parseFlavourOptions(listingData.flavourOptions) : [];
    listingData.flavours = listingData.flavourOptions.map(option => option.name);
    if (listingData.flavourOptions.length) listingData.price = String(listingData.flavourOptions[0].price);
    await Listing.findByIdAndUpdate(id, listingData);
    await catalog.rebuild();
    res.redirect("/listings");
});

app.delete("/listings/:id", requireManager, async (req, res) => {
    let { id } = req.params;
    const deleted = await Listing.findOneAndDelete({ _id: id, "stockHolds.0": { $exists: false } });
    if (!deleted) return res.status(409).send("Product unavailable or reserved for checkout.");
    await catalog.rebuild();
    res.redirect("/listings");
});

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (["MongoServerSelectionError", "MongoNetworkError", "MongoNetworkTimeoutError", "MongoNotConnectedError"].includes(error.name))
        return res.set("Retry-After", "5").status(503).json({ error: "Store temporarily unavailable. Retry with the same checkout key." });
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON." });
    if (error instanceof StockError) return res.status(409).json({ error: error.message });
    if (error instanceof LocationError) return res.status(error.status).json({ error: error.message });
    const code = error.statusCode ?? error.status;
    const status = Number.isInteger(code) && code >= 400 && code < 500 ? code : 500;
    if (status === 500) console.error("Unexpected request error", req.method, req.route?.path, error.name);
    const message = status === 500 ? "Something went wrong. Please try again later." : "The request could not be processed.";
    res.status(status).set("Cache-Control", "no-store").vary("Accept");
    if (req.path.startsWith("/api/") || req.is("application/json") || req.accepts(["json", "html"]) !== "html")
        return res.json({ error: message });
    // Keep this independent of EJS and the database so rendering failures are safe too.
    return res.type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1"><title>Gavlee | ${status}</title></head>
        <body><main><h1>Gavlee</h1><p>${message}</p><a href="/home">Return home</a></main></body></html>`);
});

async function startServer() {
    const PORT = process.env.PORT || 8080;
    try {
        await connectToDatabase();
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
        if (!demo) {
            process.exitCode = 1;
            return;
        }
        console.warn("Starting the read-only demo until MongoDB reconnects.");
    }

    if (!demo && !production && process.env.MONGODB_URI?.trim().startsWith("mongodb+srv://")) {
        const syncGavlee = require("./init/sync-listings-to-atlas.js");
        const scheduleSync = async () => {
            await syncGavlee();
            setTimeout(scheduleSync, 30_000).unref();
        };
        void scheduleSync();
    }

    app.locals.milkEnabled = !demo && process.env.MILK_SCHEDULER !== "off" &&
        app.locals.transactions;
    if (app.locals.milkEnabled) require("./jobs/milk").startScheduler();
    else {
        const reason = demo ? "AUTH_MODE=demo" :
            process.env.MILK_SCHEDULER === "off" ? "MILK_SCHEDULER=off" :
                "MongoDB topology does not support transactions";
        const hint = reason === "MongoDB topology does not support transactions"
            ? ` Check the effective ${databaseUriSource()} setting; MONGODB_URI takes precedence over MONGODB_PASSWORD.`
            : "";
        console.warn(`Automatic milk deliveries disabled: ${reason}.${hint}`);
    }

    if (app.locals.transactions && process.env.CATALOG_WATCH === "on")
        require("./jobs/catalogWatch").watchCatalog();
    if ((!demo || process.env.RAZORPAY_KEY_ID?.startsWith("rzp_test_")) && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET &&
        process.env.PAYMENT_RECONCILIATION !== "off") require("./jobs/payments").start(finishDrop);

    app.listen(PORT, "0.0.0.0", () => {
        console.log(`Server is listening to port ${PORT}`);
    });
}

// Importing the app leaves server startup to the caller.
if (require.main === module) startServer();

module.exports = app;
