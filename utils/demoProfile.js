const { createHash } = require("node:crypto");
const defaultHome = { label: "Home", address: "Akshay's House", area: "PCMC, Pune", shortArea: "PCMC, Pune" };

function demoProfile(body) {
    if (body?.role !== "customer" || typeof body.visitor !== "string" ||
        !/^[a-f0-9-]{36}$/.test(body.visitor)) return null;
    const profile = sampleDetails(body);
    if (!profile) return null;
    return { ...profile, id: createHash("sha256").update(body.visitor).digest("hex").slice(0, 32) };
}

function sampleDetails({ name, address, location }) {
    if (![name, address, location].every(v => typeof v === "string" && v.trim()) ||
        name.length > 70 || address.trim().length < 3 || address.length > 160 || location.length > 100) return null;
    return {
        name: name.trim(),
        home: { label: "Home", address: address.trim(), area: location.trim(), shortArea: location.trim() },
    };
}
module.exports = { demoProfile, defaultHome, sampleDetails };
