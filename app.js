const express = require("express");
const app = express();
const mongoose = require("mongoose");
const { databaseUri, databaseName } = require("./database-config.js");
const Listing = require("./models/listing.js");
const { data: seedListings } = require("./init/data.js");
const Order = require("./models/order.js");
const Account = require("./models/account");
const path = require("path");
const methodOverride = require("method-override");
const ejsMate = require("ejs-mate");
const crypto = require("crypto");
const DELIVERY_FEE = 80;
const razorpay = require("./routes/razorpay");

let mongoConnection;
const production = process.env.NODE_ENV === "production";

async function connectToDatabase() {
    // Share the connection attempt across requests and clear it on failure so a later request can retry.
    mongoConnection ??= mongoose.connect(databaseUri(), {
        dbName: databaseName,
        serverSelectionTimeoutMS: 5000,
    }).then(() => {
        console.log("MongoDB connected.");
    }).catch(error => {
        mongoConnection = undefined;
        throw error;
    });
    await mongoConnection;
}

async function requireDatabase(req, res, next) {
    try {
        await connectToDatabase();
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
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
app.locals.mapsBrowserKey = process.env.GOOGLE_MAPS_BROWSER_KEY?.trim() || "";
app.locals.mapsMapId = process.env.GOOGLE_MAPS_MAP_ID?.trim() || "DEMO_MAP_ID";
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
// Verify the exact bytes before any form or JSON middleware can transform them.
app.post(["/api/webhooks/razorpay", "/webhooks/razorpay"],
    express.raw({ type: "application/json", limit: "1mb", inflate: false }),
    razorpay.webhook(connectToDatabase, finishDrop)
);
app.use(express.urlencoded({ extended: true, limit: "4mb" }));
app.use(express.json({ limit: "3mb" }));
// Product forms submit POST and use this query parameter to request PUT or DELETE.
app.use(methodOverride("_method"));
app.engine('ejs', ejsMate);
// Paths such as /images/milk.jpeg map to files under public/.
app.use(express.static(path.join(__dirname, "public")));
app.use("/leaflet", express.static(path.join(__dirname, "node_modules/leaflet/dist")));
app.get("/health", (req, res) => {
    const connected = mongoose.connection.readyState === 1;
    res.status(connected ? 200 : 503).json({ status: connected ? "ok" : "database unavailable" });
});
// Catalog, account and order routes need MongoDB even for guest requests.
const { outside, resolveLocation, checkoutAddress, formatAddress, LocationError } = require("./utils/location");
const accounts = require("./routes/account");
app.use(["/listings", "/orders", "/account"], requireDatabase);
app.use(accounts.identify);
app.use("/account", accounts.router);

app.get("/", (req, res) => res.render("listings/intro.ejs"));
app.get("/home", (req, res) => res.render("listings/home.ejs"));
app.get("/inventor", (req, res) => res.render("listings/inventor.ejs"));
app.get("/cart", (req, res) => res.render("listings/cart.ejs", { deliveryFee: DELIVERY_FEE }));
// Check the current catalog so an old cart still shows the right pickup options.
app.post("/cart/pickup-availability", requireDatabase, async (req, res, next) => {
    try {
        const { ids } = req.body || {};
        if (!Array.isArray(ids)) return res.sendStatus(400);
        const validIds = ids.filter(id => typeof id === "string" && mongoose.isObjectIdOrHexString(id));
        const listings = await Listing.find({ _id: { $in: validIds }, storePickup: true }).select("_id").lean();
        res.json(listings.map(listing => String(listing._id)));
    } catch (error) { next(error); }
});
app.get("/outside-delivery-area", (req, res) => res.render("outside", { message: outside }));
app.post("/locations", async (req, res) => {
    res.json(await resolveLocation(req.body?.location));
});
app.post("/cart/address", async (req, res) => {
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
app.post("/orders", async (req, res, next) => {
    try {
        const { items, fulfillment: defaultFulfillment, paymentMethod } = req.body || {};
        if (!Array.isArray(items) || !items.length || items.length > 50) return res.status(400).json({ error: "Your cart is empty or too large." });
        const { member } = res.locals;
        const customerName = member?.name || "Gavlee customer";
        const customerPhone = member?.phone || "";
        const customerEmail = member?.email || "";

        // Recalculate item prices from the catalog because the cart is stored in the browser.
        let subtotal = 0;
        let gst = 0;
        const orderItems = [];
        for (const item of items) {
            // Older carts sent one fulfillment choice for the whole order.
            const itemFulfillment = item?.fulfillment ?? defaultFulfillment;
            if (!item || !["delivery", "pickup"].includes(itemFulfillment)) return res.status(400).json({ error: "Choose delivery or store pickup for each item." });
            const quantity = Number(item.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return res.status(400).json({ error: "Check the quantity for each item." });
            const listing = await Listing.findById(item.id);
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
            // Round GST per item line to match the estimate shown in the cart.
            gst += Math.round(unitPrice * quantity * 0.18 * 100) / 100;
            orderItems.push({ listing: listing._id, title: listing.title, image: listing.image, flavour, quantity, unitPrice, fulfillment: itemFulfillment });
        }
        subtotal = Math.round(subtotal * 100) / 100;
        gst = Math.round(gst * 100) / 100;
        // Any delivery item means the order needs an address and one delivery fee.
        const hasDelivery = orderItems.some(item => item.fulfillment === "delivery");
        const hasPickup = orderItems.some(item => item.fulfillment === "pickup");
        const fulfillment = hasDelivery && hasPickup ? "mixed" : hasDelivery ? "delivery" : "pickup";
        const paymentMethods = hasDelivery ? ["cod", "online"] : ["pay-at-store", "online"];
        if (!paymentMethods.includes(paymentMethod)) return res.status(400).json({ error: "Choose a payment method." });
        const place = hasDelivery ? await checkoutAddress(req.body, member) : null;
        const deliveryAddress = formatAddress(place);
        const shipping = hasDelivery ? DELIVERY_FEE : 0;
        let reference;
        let order;
        // Retry if the generated reference collides with an existing order.
        for (let attempt = 0; attempt < 3; attempt++) {
            reference = `REF${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
            try {
                const total = Math.round((subtotal + gst + shipping) * 100) / 100;
                const orderData = {
                    account: member?._id, reference, items: orderItems,
                    customer: { name: customerName, phone: customerPhone, email: customerEmail },
                    fulfillment, address: deliveryAddress,
                    temporaryDrop: hasDelivery ? member?.drop?._id : undefined,
                    deliveryPoint: place ? { lat: place.lat, lng: place.lng } : undefined,
                    paymentMethod, subtotal, gst, shipping, total,
                    status: paymentMethod === "online" ? "pending" : "placed",
                };
                // Save online orders as pending until Razorpay confirms the payment.
                if (paymentMethod === "online") {
                    const keyId = process.env.RAZORPAY_KEY_ID;
                    const keySecret = process.env.RAZORPAY_KEY_SECRET;
                    if (!keyId || !keySecret) return res.status(503).json({ error: "Online payment is not ready yet. Add the Razorpay keys to the server environment." });
                    const razorpayResponse = await fetch("https://api.razorpay.com/v1/orders", {
                        method: "POST",
                        headers: { "Authorization": `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`, "Content-Type": "application/json" },
                        // Razorpay expects amounts in paise.
                        body: JSON.stringify({ amount: Math.round(total * 100), currency: "INR", receipt: reference, notes: { gavlee_reference: reference } }),
                    });
                    const razorpayOrder = await razorpayResponse.json();
                    if (!razorpayResponse.ok) return res.status(502).json({ error: razorpayOrder.error?.description || "Could not start online payment. Please try again." });
                    orderData.razorpayOrderId = razorpayOrder.id;
                    order = await Order.create(orderData);
                    return res.status(201).json({ online: true, keyId, razorpayOrderId: razorpayOrder.id, reference, total, customer: order.customer });
                }
                order = await Order.create(orderData);
                break;
            } catch (error) { if (error.code !== 11000) throw error; }
        }
        if (!order) return res.status(500).json({ error: "Could not create an order reference. Please try again." });
        await finishDrop(order);
        res.status(201).json({ reference: order.reference, total: order.total, fulfillment: order.fulfillment });
    } catch (error) { next(error); }
});
// Verify the checkout signature and confirm capture with Razorpay before placing the order.
app.post("/orders/razorpay/verify", async (req, res, next) => {
    try {
        const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body || {};
        const secret = process.env.RAZORPAY_KEY_SECRET;
        if (!process.env.RAZORPAY_KEY_ID || !secret || typeof razorpayOrderId !== "string" || !razorpayOrderId || typeof razorpayPaymentId !== "string" || !razorpayPaymentId || !razorpaySignature) return res.status(400).json({ error: "Payment details are incomplete." });
        if (!razorpay.validSignature(`${razorpayOrderId}|${razorpayPaymentId}`, razorpaySignature, secret)) {
            return res.status(400).json({ error: "Payment verification failed." });
        }
        const order = await Order.findOne({ razorpayOrderId, paymentMethod: "online" });
        if (!order) return res.status(404).json({ error: "The pending order could not be found." });
        const keyId = process.env.RAZORPAY_KEY_ID;
        const paymentResponse = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
            headers: { "Authorization": `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` },
        });
        const payment = await paymentResponse.json();
        if (!paymentResponse.ok || payment.id !== razorpayPaymentId || payment.order_id !== razorpayOrderId || payment.status !== "captured" || payment.amount !== Math.round(order.total * 100) || payment.currency !== "INR") return res.status(400).json({ error: "Payment is not confirmed as captured yet." });
        const result = await razorpay.confirmCapture(order, razorpayPaymentId);
        if (result === "conflict") return res.status(409).json({ error: "Payment does not match this order." });
        if (result === "placed") await finishDrop(order);
        res.json({ reference: order.reference, total: order.total, fulfillment: order.fulfillment });
    } catch (error) { next(error); }
});
app.get("/checkout/online", (req, res) => res.redirect("/cart"));

// Product catalog and management
const catalogPositions = new Map(
    seedListings.map(({ title }, index) => [title.trim().toUpperCase(), index])
);

function catalogPosition(listing) {
    return catalogPositions.get(listing.title?.trim().toUpperCase()) ?? seedListings.length;
}

app.get("/listings", async (req, res) => {
    const allListings = await Listing.find({}).sort({ _id: 1 });
    allListings.sort((first, second) => catalogPosition(first) - catalogPosition(second));
    res.render("./listings/index.ejs", { allListings });
});

// Register the fixed path before the parameterized product detail route.
app.get("/listings/new", (req, res) => {
    res.render("listings/new.ejs");
});

app.get("/listings/:id", async (req, res) => {
    let { id } = req.params;
    const listing = await Listing.findById(id);
    res.render("listings/show.ejs", { listing });
});

app.post("/listings", async (req, res) => {
    const listingData = { ...req.body.listing };
    if (listingData.storePickup !== undefined) listingData.storePickup = listingData.storePickup === "true" || listingData.storePickup === true;
    listingData.hasFlavours = listingData.hasFlavours === "true";
    if (listingData.image && !/^https?:\/\//i.test(listingData.image)) {
        listingData.image = listingData.image.replace(/^public\//, "");
        if (!listingData.image.startsWith("/")) listingData.image = `/${listingData.image}`;
    }
    listingData.flavourOptions = listingData.hasFlavours ? parseFlavourOptions(listingData.flavourOptions) : [];
    listingData.flavours = listingData.flavourOptions.map(option => option.name);
    if (listingData.flavourOptions.length) listingData.price = String(listingData.flavourOptions[0].price);
    const newListing = new Listing(listingData);
    await newListing.save();
    res.redirect("/listings");
});

app.get("/listings/:id/edit", async (req, res) => {
    let { id } = req.params;
    const listing = await Listing.findById(id);
    res.render("listings/edit.ejs", { listing });
});

app.put("/listings/:id", async (req, res) => {
    let { id } = req.params;
    const listingData = { ...req.body.listing };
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
    res.redirect("/listings");
});

app.delete("/listings/:id", async (req, res) => {
    let { id } = req.params;
    let deletedListing = await Listing.findByIdAndDelete(id);
    console.log(deletedListing);
    res.redirect("/listings");
});

app.use((error, req, res, next) => {
    if (error instanceof LocationError) return res.status(error.status).json({ error: error.message });
    next(error);
});

async function startServer() {
    const PORT = process.env.PORT || 8080;
    try {
        await connectToDatabase();
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
        process.exitCode = 1;
        return;
    }

    if (!production && process.env.MONGODB_URI?.trim().startsWith("mongodb+srv://")) {
        const syncGavlee = require("./init/sync-listings-to-atlas.js");
        const scheduleSync = async () => {
            await syncGavlee();
            setTimeout(scheduleSync, 30_000).unref();
        };
        void scheduleSync();
    }

    app.listen(PORT, "0.0.0.0", () => {
        console.log(`Server is listening to port ${PORT}`);
    });
}

// Importing the app leaves server startup to the caller.
if (require.main === module) startServer();

module.exports = app;
