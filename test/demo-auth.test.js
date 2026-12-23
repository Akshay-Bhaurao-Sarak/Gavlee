const test = require("node:test");
const assert = require("node:assert/strict");
const allowed = require("../utils/accountOrigin");

test("Only same-origin demo requests can use the old null origin", () => {
    function check(demo, origin, site) {
        const headers = { host: "store.example", origin, "sec-fetch-site": site };
        return allowed({ app: { locals: { demo } }, get: name => headers[name] });
    }
    assert.equal(check(true, "null", "same-origin"), true);
    assert.equal(check(false, "null", "same-origin"), false);
    assert.equal(check(true, "null", undefined), false);
    for (const demo of [true, false]) {
        assert.equal(check(demo, "https://store.example", "same-origin"), true);
        assert.equal(check(demo, "https://other.example", "cross-site"), false);
        assert.equal(check(demo, "https://other.example", undefined), false);
    }
});
