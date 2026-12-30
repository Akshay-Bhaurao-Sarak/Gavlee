const accountOriginAllowed = require("../utils/accountOrigin");
// A separate, read-only router. A preview role must never reach database routes.
const router = require("express").Router();
const { defaultHome, demoProfile, sampleDetails } = require("../utils/demoProfile");
const Account = require("../models/account");
const Listing = require("../models/listing");
const { ProductTrie } = require("../utils/structures");
const products = require("../init/data").data.map((item, i) => new Listing({
    ...item, _id: (i + 1).toString(16).padStart(24, "0"), stock: 30, storePickup: true,
}));
const search = new ProductTrie();
for (const product of products) search.insert(product);
const cookie = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" };

router.use((req, res, next) => {
    const session = req.headers.cookie?.match(/(?:^|;\s*)gavleePreview=(customer|staff)(?:\.([a-zA-Z0-9_-]+))?(?:;|$)/);
    const role = session?.[1];
    let profile;
    if (session?.[2]) {
        try {
            profile = sampleDetails(JSON.parse(Buffer.from(session[2], "base64url").toString()));
        } catch { /* Ignore malformed sample profiles. */ }
    }
    res.locals.sample = session?.[2];
    const manager = role === "staff";
    const member = role ? new Account({
        ...(manager ? require("../utils/storeFixtures").manager : { name: profile?.name || "Akshay" }), role, email: "customer@example.invalid",
        addresses: [profile?.home || defaultHome],
    }) : null;
    res.set("Cache-Control", "private, no-store");
    Object.assign(res.locals, { preview: true, member, manager, canTrack: false });
    next();
});
router.post(["/account/login", "/account/signup", "/account/logout"], (req, res) => {
    if (!accountOriginAllowed(req)) return res.sendStatus(403);
    if (req.path === "/account/logout") {
        res.clearCookie("gavleePreview", cookie);
        return res.redirect(303, "/");
    }
    const role = req.body?.role ?? "customer";
    if (!["customer", "staff"].includes(role)) return res.sendStatus(400);
    const profile = demoProfile(req.body);
    if (req.path === "/account/signup" && !profile) return res.sendStatus(400);
    // Keep only sample display fields in the browser session, never credentials.
    const sample = profile ? Buffer.from(JSON.stringify({
        name: profile.name, address: profile.home.address,
        location: profile.home.area,
    })).toString("base64url") : res.locals.sample;
    res.cookie("gavleePreview", sample ? role + "." + sample : role, cookie);
    return res.redirect(303, "/home");
});
router.get("/", (req, res) => res.render("listings/intro"));
router.get("/home", (req, res) => res.render("listings/home"));
const workforce = require("./workforce");
router.get("/manage/:section", (req, res, next) => res.locals.manager ? workforce.page(req, res, next) : res.sendStatus(403), workforce.errors);
router.get(["/privacy", "/terms"], (req, res) => res.render("storeInfo", { privacy: req.path === "/privacy" }));
router.get("/inventor", (req, res) => res.render("listings/inventor"));
router.get("/account/staff/alerts", (req, res) => res.locals.manager
    ? res.render("includes/stockAlerts", { inventory: { urgent: [], low: [] } }) : res.sendStatus(403));
router.get("/account/:page", (req, res) => {
    const { page } = req.params;
    const titles = { login: "Log In", signup: "Create Account", staff: "Store Dashboard" };
    if (!Object.hasOwn(titles, page)) return res.redirect("/home");
    if (page === "staff" && !res.locals.manager) return res.sendStatus(403);
    res.render("account", { page, section: req.query.view || "", ops: null, title: Object.hasOwn(req.app.locals.staffLinks, req.query.view) ? req.app.locals.staffLinks[req.query.view] : titles[page], message: "", customers: [], orders: [],
        inventory: { urgent: [], low: [] } });
});
router.get("/api/products/suggest", (req, res) => res.json(search.searchPrefix(String(req.query.q || ""))));
router.get("/api/products/stock", (req, res) => res.json(Object.fromEntries(products.map(p => [p.id, p.stock]))));
router.get("/listings", (req, res) => res.render("listings/index", { allListings: products }));
router.get("/listings/new", (req, res) => res.locals.manager ? res.render("listings/new") : res.sendStatus(403));
router.get(["/listings/:id", "/listings/:id/edit"], (req, res) => {
    const edit = req.path.replace(/\/$/, "").endsWith("/edit");
    if (edit && !res.locals.manager) return res.sendStatus(403);
    const listing = products.find(item => item.id === req.params.id);
    if (!listing) return res.sendStatus(404);
    res.render(edit ? "listings/edit" : "listings/show", { listing });
});
router.get("/cart", (req, res) => res.locals.manager ? res.redirect("/home")
    : res.render("listings/cart", { deliveryFee: req.app.locals.deliveryFee }));
router.post("/cart/address", (req, res) => {
    const { address, location } = req.body || {};
    if (typeof address !== "string" || address.trim().length < 3 || typeof location !== "string" || !location.trim()) {
        return res.status(400).json({ error: "Enter your building, street and locality." });
    }
    res.json({ address: [address.trim(), location.trim()].join(", ") });
});
router.post("/cart/pickup-availability", (req, res) => res.json(products.filter(p => req.body?.ids?.includes?.(p.id)).map(p => p.id)));
router.use((req, res) => res.status(503).json({ error: "Preview only. Changes and checkout require a database connection." }));
module.exports = router;
