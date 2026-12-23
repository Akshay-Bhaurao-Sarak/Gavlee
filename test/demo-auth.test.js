const test = require("node:test");
const assert = require("node:assert/strict");
const source = require("node:fs").readFileSync(require.resolve("../public/js/demo-auth.js"), "utf8");

test("Tab-local demo signup, verification, returning login and blank access", async () => {
    const saved = new Map();
    function open(values) {
        const fields = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
        const submitted = {};
        const handlers = {};
        const access = {
            elements: fields,
            addEventListener(_, callback) { handlers.start = callback; },
            append(input) { submitted[input.name] = input.value; },
            replaceChildren() {},
            submit() { submitted.sent = true; },
        };
        const verify = {
            elements: { code: { focus() {} } },
            addEventListener(_, callback) { handlers.verify = callback; },
        };
        const elements = { access, verify, feedback: {}, demoCode: {} };
        require("node:vm").runInNewContext(source, {
            crypto: require("node:crypto").webcrypto, TextEncoder, FormData,
            sessionStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
            document: { getElementById: id => elements[id], createElement: () => ({}) },
        });
        const event = { preventDefault() {} };
        return {
            start: () => handlers.start(event), submitted, feedback: elements.feedback,
            verify(code = elements.demoCode.textContent) {
                verify.elements.code.value = code;
                handlers.verify(event);
            },
        };
    }
    const creds = { role: "customer", email: "sample@example.test", password: "example-password" };
    const signup = open({ ...creds, name: "Sample", address: "Office 42", location: "Wakad" });
    await signup.start();
    signup.verify("000000");
    assert.equal(signup.submitted.sent, undefined);
    signup.verify();
    assert.equal(signup.submitted.address, "Office 42");
    assert.equal(signup.submitted.email, undefined);
    assert.equal(signup.submitted.password, undefined);
    assert.ok(![...saved.values()][0].includes(creds.password));
    const wrong = open({ ...creds, password: "another-password" });
    await wrong.start();
    assert.match(wrong.feedback.textContent, /Check the demo account/);
    const login = open(creds);
    await login.start();
    login.verify();
    assert.deepEqual(login.submitted, signup.submitted);
    for (const role of ["customer", "staff"]) {
        const quick = open({ role, email: "", password: "" });
        await quick.start();
        assert.deepEqual(quick.submitted, { role, sent: true });
    }
});
