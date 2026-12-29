// Only fixed labels are retained. Neither URLs nor customer details enter metrics.
const { timingSafeEqual } = require("node:crypto");
const buckets = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, Infinity];
function install(app) {
    const counts = new Map();
    const timings = new Map();
    app.get("/metrics", (req, res) => {
        const token = process.env.METRICS_TOKEN;
        if (!token || token.length < 32) return res.sendStatus(404);
        const given = Buffer.from(req.get("authorization") || "");
        const expected = Buffer.from("Bearer " + token);
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) return res.sendStatus(403);
        const name = "gavlee_http_duration_seconds";
        const lines = ["# TYPE gavlee_http_responses_total counter"];
        for (const [status, count] of counts)
            lines.push(`gavlee_http_responses_total{status="${status}"} ${count}`);
        lines.push("# TYPE " + name + " histogram");
        for (const [group, data] of timings) {
            const label = `group="${group}"`;
            buckets.forEach((bound, i) =>
                lines.push(
                    `${name}_bucket{${label},le="${bound === Infinity ? "+Inf" : bound}"} ${data.counts[i]}`,
                ),
            );
            lines.push(`${name}_sum{${label}} ${data.sum}`, `${name}_count{${label}} ${data.counts.at(-1)}`);
        }
        res.set("Cache-Control", "no-store")
            .type("text/plain")
            .send(lines.join("\n") + "\n");
    });
    app.use((req, res, next) => {
        const start = performance.now();
        const group =
            req.path === "/api/products/suggest"
                ? "search"
                : req.path === "/orders"
                  ? "checkout"
                  : req.path.startsWith("/account/")
                    ? "account"
                    : "other";
        res.once("finish", () => {
            const seconds = (performance.now() - start) / 1000;
            counts.set(res.statusCode, (counts.get(res.statusCode) || 0) + 1);
            if (!timings.has(group)) timings.set(group, { sum: 0, counts: buckets.map(() => 0) });
            const data = timings.get(group);
            data.sum += seconds;
            buckets.forEach((bound, i) => {
                if (seconds <= bound) data.counts[i]++;
            });
        });
        next();
    });
}
module.exports = { install };
