// Older demo pages used no-referrer, which can produce Origin: null on POST.
// Accept that case only with browser confirmation of a same-origin demo request.
module.exports = function accountOriginAllowed(req) {
    const site = req.get("sec-fetch-site");
    if (site && site !== "same-origin") return false;
    const origin = req.get("origin");
    if (!origin) return true;
    if (origin === "null") return req.app.locals.demo && site === "same-origin";
    return URL.parse(origin)?.host === req.get("host");
};
