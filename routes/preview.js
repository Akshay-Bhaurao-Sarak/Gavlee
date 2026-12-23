// A separate, read-only router. A preview role must never reach database routes.
const router = require("express").Router();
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
    const role = req.headers.cookie?.match(/(?:^|;\s*)gavleePreview=(customer|staff)(?:;|$)/)?.[1];
    const manager = role === "staff";
    const member = role ? new Account({
        name: manager ? "Demo Manager" : "Demo Customer", role, email: "demo@example.invalid",
    }) : null;
    res.set("Cache-Control", "private, no-store");
    Object.assign(res.locals, { preview: true, member, manager, canTrack: false });
    next();
});
router.post(["/account/login", "/account/logout"], (req, res) => {
    if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return res.sendStatus(403);
    if (req.headers.origin && URL.parse(req.headers.origin)?.host !== req.get("host")) return res.sendStatus(403);
    if (req.path === "/account/logout") {
        res.clearCookie("gavleePreview", cookie);
        return res.redirect(303, "/home");
    }
    const role = req.body?.role ?? "customer";
    if (!["customer", "staff"].includes(role)) return res.sendStatus(400);
    res.cookie("gavleePreview", role, cookie);
    return res.redirect(303, role === "staff" ? "/account/staff" : "/home");
});
router.get("/", (req, res) => res.render("listings/intro"));
router.get("/home", (req, res) => res.render("listings/home"));
router.get("/inventor", (req, res) => res.render("listings/inventor"));
router.get("/account/staff/alerts", (req, res) => res.locals.manager
    ? res.render("includes/stockAlerts", { inventory: { urgent: [], low: [] } }) : res.sendStatus(403));
router.get("/account/:page", (req, res) => {
    const { page } = req.params;
    const titles = { login: "Log In", signup: "Create Account", staff: "Store Dashboard" };
    if (!Object.hasOwn(titles, page)) return res.redirect("/home");
    if (page === "staff" && !res.locals.manager) return res.sendStatus(403);
    res.render("account", { page, title: titles[page], message: "", customers: [], orders: [],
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
router.get("/cart", (req, res) => res.locals.manager ? res.redirect("/account/staff")
    : res.render("listings/cart", { deliveryFee: req.app.locals.deliveryFee }));
router.post("/cart/pickup-availability", (req, res) => res.json(products.filter(p => req.body?.ids?.includes?.(p.id)).map(p => p.id)));
router.use((req, res) => res.status(503).json({ error: "Preview only. Changes and checkout require a database connection." }));
module.exports = router;
