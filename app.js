const express = require("express");
const app = express();
const mongoose = require("mongoose");
const Listing = require("./models/listing.js");
const Order = require("./models/order.js");
const path = require("path");
const methodOverride = require("method-override");
const ejsMate = require("ejs-mate");
const crypto = require("crypto");
const DELIVERY_FEE = 80;
const raizorpay = "razorpay"

let mongoConnection;
const production = process.env.NODE_ENV === "production";

async function connectToDatabase() {
    // Prefer the full connection URI, with an Atlas password as a deployment fallback.
    let uri = process.env.MONGODB_URI?.trim();
    const atlasPassword = process.env.MONGODB_PASSWORD;
    if (!uri && atlasPassword) {
        const username = encodeURIComponent(process.env.MONGODB_USERNAME || "akshay9680952_db_user");
        const password = encodeURIComponent(atlasPassword);
        const clusterHost = process.env.MONGODB_CLUSTER_HOST || "cluster0.3ysk7ac.mongodb.net";
        uri = `mongodb+srv://${username}:${password}@${clusterHost}/gavlee?retryWrites=true&w=majority&appName=Cluster0`;
    }

    if (!uri && production) {
        throw new Error("Set MONGODB_URI or MONGODB_PASSWORD to connect to MongoDB Atlas.");
    }

    // Share the connection attempt across requests and clear it on failure so a later request can retry.
    mongoConnection ??= mongoose.connect(uri || "mongodb://127.0.0.1:27017/gavlee", {
        dbName: "gavlee",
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

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
// Parse bracketed product form fields into nested objects for listing and flavour options.
app.use(express.urlencoded({ extended: true, limit: "4mb"}));
// Register this before the JSON parser because Razorpay signs the original request bytes.
app.post("/webhooks/razorpay", express.raw({ type: "application/json", limit: "1mb" }), async (req, res, next) => {
    try {
        const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
        const signature = req.get("x-razorpay-signature");
        if (!webhookSecret || !signature || !Buffer.isBuffer(req.body)) return res.sendStatus(400);
        const expected = crypto.createHmac("sha256", webhookSecret).update(req.body).digest();
        let received;
        try { received = Buffer.from(signature, "hex"); } catch { return res.sendStatus(400); }
        if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return res.sendStatus(400);

        const event = JSON.parse(req.body.toString("utf8"));
        if (event.event === "payment.captured") {
            const payment = event.payload?.payment?.entity;
            if (payment?.order_id && payment?.id) {
                await connectToDatabase();
                const order = await Order.findOne({ razorpayOrderId: payment.order_id, paymentMethod: "online" });
                if (order && payment.amount === Math.round(order.total * 100) && payment.currency === "INR") {
                    // The checkout callback may confirm the same order concurrently.
                    if (order.status === "pending") {
                        const updated = await Order.findOneAndUpdate(
                            { _id: order._id, status: "pending", razorpayPaymentId: null },
                            { $set: { status: "placed", razorpayPaymentId: payment.id } }
                        );
                        if (!updated) {
                            const current = await Order.findById(order._id);
                            if (current?.status !== "placed" || current.razorpayPaymentId !== payment.id) return res.sendStatus(409);
                        }
                    } else if (order.razorpayPaymentId && order.razorpayPaymentId !== payment.id) {
                        return res.sendStatus(409);
                    }
                }
            }
        }
        res.sendStatus(200);
    } catch (error) { next(error); }
});
app.use(express.json({ limit: "3mb" }));
// Product forms submit POST and use this query parameter to request PUT or DELETE.
app.use(methodOverride("_method"));
app.engine('ejs', ejsMate);
// Paths such as /images/milk.jpeg map to files under public/.
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (req, res) => {
    const connected = mongoose.connection.readyState === 1;
    res.status(connected ? 200 : 503).json({ status: connected ? "ok" : "database unavailable" });
});
// Only routes that need persisted listings or orders wait for MongoDB.
app.use(["/listings", "/orders"], requireDatabase);

app.get("/", (req, res) => res.render("listings/intro.ejs"));
app.get("/home", (req, res) => res.render("listings/home.ejs"));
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
app.post("/cart/address", async (req, res, next) => {
    try {
        const address = String(req.body.address || "").trim().slice(0, 500);
        if (address.length < 8) return res.status(400).json({ error: "Enter a complete delivery address." });
        res.json({ address });
    } catch (error) { next(error); }
});
app.post("/orders", async (req, res, next) => {
    try {
        const { items, fulfillment: defaultFulfillment, paymentMethod, address } = req.body || {};
        if (!Array.isArray(items) || !items.length || items.length > 50) return res.status(400).json({ error: "Your cart is empty or too large." });
        const customerName = "Gavlee customer";
        const customerPhone = "";
        const customerEmail = "";
        const deliveryAddress = String(address || "").trim().slice(0, 500);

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
        if (hasDelivery && deliveryAddress.length < 8) return res.status(400).json({ error: "Enter a complete delivery address." });
        const shipping = hasDelivery ? DELIVERY_FEE : 0;
        let reference;
        let order;
        // Retry if the generated reference collides with an existing order.
        for (let attempt = 0; attempt < 3; attempt++) {
            reference = `REF${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
            try {
                const total = Math.round((subtotal + gst + shipping) * 100) / 100;
                const orderData = { reference, items: orderItems, customer: { name: customerName || "Gavlee customer", phone: customerPhone, email: customerEmail }, fulfillment, address: hasDelivery ? deliveryAddress : "", paymentMethod, subtotal, gst, shipping, total, status: paymentMethod === "online" ? "pending" : "placed" };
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
        res.status(201).json({ reference: order.reference, total: order.total, fulfillment: order.fulfillment });
    } catch (error) { next(error); }
});
// Verify the checkout signature and confirm capture with Razorpay before placing the order.
app.post("/orders/razorpay/verify", async (req, res, next) => {
    try {
        const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body || {};
        const secret = process.env.RAZORPAY_KEY_SECRET;
        if (!process.env.RAZORPAY_KEY_ID || !secret || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) return res.status(400).json({ error: "Payment details are incomplete." });
        const order = await Order.findOne({ razorpayOrderId, paymentMethod: "online" });
        if (!order) return res.status(404).json({ error: "The pending order could not be found." });
        const expected = crypto.createHmac("sha256", secret).update(`${razorpayOrderId}|${razorpayPaymentId}`).digest();
        const received = Buffer.from(String(razorpaySignature), "hex");
        if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return res.status(400).json({ error: "Payment verification failed." });
        const keyId = process.env.RAZORPAY_KEY_ID;
        const paymentResponse = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
            headers: { "Authorization": `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` },
        });
        const payment = await paymentResponse.json();
        if (!paymentResponse.ok || payment.order_id !== razorpayOrderId || payment.status !== "captured" || payment.amount !== Math.round(order.total * 100) || payment.currency !== "INR") return res.status(400).json({ error: "Payment is not confirmed as captured yet." });
        // The webhook may have already confirmed this payment while checkout was open.
        if (order.status === "placed") {
            if (order.razorpayPaymentId !== razorpayPaymentId) return res.status(409).json({ error: "This order was confirmed with a different payment." });
        } else {
            const updated = await Order.findOneAndUpdate(
                { _id: order._id, status: "pending", razorpayPaymentId: null },
                { $set: { status: "placed", razorpayPaymentId } },
                { new: true }
            );
            if (!updated) {
                const current = await Order.findById(order._id);
                if (current?.status !== "placed" || current.razorpayPaymentId !== razorpayPaymentId) return res.status(409).json({ error: "Payment confirmation is already being processed." });
            }
        }
        res.json({ reference: order.reference, total: order.total, fulfillment: order.fulfillment });
    } catch (error) { next(error); }
});
app.get("/checkout/online", (req, res) => res.redirect("/cart"));

// Product catalog and management
app.get("/listings", async (req, res) => {
    const allListings = await Listing.find({});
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
