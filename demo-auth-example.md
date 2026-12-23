# Inactive demo authentication example

This earlier browser-only simulation is kept for code review. The app does not load it. It required a separate verification form and was never intended for real authentication. Live authentication uses the server routes in `routes/account.js`.

```javascript
// Demo only. No passwords or email addresses are submitted to the shared demo.
(() => {
    const form = document.getElementById("access");
    const verify = document.getElementById("verify");
    const feedback = document.getElementById("feedback");
    const signup = Boolean(form.elements.address);
    const key = "gavlee.demo.profile.v1";
    let pending, code, expires, attempts;
    function error(message) {
        feedback.textContent = message;
        feedback.hidden = false;
    }
    async function verifier(password, salt) {
        const encoder = new TextEncoder();
        const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
        const bytes = await crypto.subtle.deriveBits({
            name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: 600000,
        }, material, 256);
        return Array.from(new Uint8Array(bytes)).join(".");
    }
    function enter(profile) {
        const data = new FormData();
        data.set("role", form.elements.role.value);
        if (profile) {
            for (const field of ["name", "address", "location", "visitor"]) data.set(field, profile[field]);
        }
        form.replaceChildren();
        for (const [name, value] of data) {
            const input = document.createElement("input");
            input.type = "hidden";
            input.name = name;
            input.value = value;
            form.append(input);
        }
        form.submit();
    }
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const fields = form.elements;
        const email = fields.email.value.trim().toLowerCase();
        const password = fields.password.value;
        if (!signup && !email && !password) return enter();
        if (!email || !password) return error("Enter both fields or leave both blank for quick access.");
        if (fields.role.value === "staff") return enter();
        feedback.hidden = true;
        try {
            if (signup) {
                const name = fields.name.value.trim(), address = fields.address.value.trim(), location = fields.location.value.trim();
                if (!name || address.length < 3 || !location) return error("Enter your name and complete service address.");
                const visitor = crypto.randomUUID();
                pending = { name, email, address, location, visitor, verifier: await verifier(password, visitor) };
            } else {
                pending = JSON.parse(sessionStorage.getItem(key));
                if (!pending || pending.email !== email || pending.verifier !== await verifier(password, pending.visitor)) {
                    return error("Check the demo account created in this tab, or leave both fields blank.");
                }
            }
            code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
            expires = Date.now() + 600000;
            attempts = 5;
            fields.password.value = "";
            document.getElementById("demoCode").textContent = code;
            form.hidden = true;
            verify.hidden = false;
            verify.elements.code.focus();
        } catch {
            error("Allow browser storage and use HTTPS or localhost to try registration.");
        }
    });
    verify.addEventListener("submit", event => {
        event.preventDefault();
        if (!pending || Date.now() >= expires || !attempts) return error("Code expired. Reload to start again.");
        if (verify.elements.code.value !== code) {
            attempts--;
            return error(attempts ? "Incorrect code. Try again." : "Too many attempts. Reload to start again.");
        }
        try { sessionStorage.setItem(key, JSON.stringify(pending)); }
        catch { return error("Allow storage in this tab to continue."); }
        enter(pending);
    });
})();

```
