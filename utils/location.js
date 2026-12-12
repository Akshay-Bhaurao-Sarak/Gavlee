// Resolve only a public locality or a map point. Building and gate details stay in Gavlee.
const cache = new Map();
const outside = "Sorry, we currently deliver only in India.";
class LocationError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

async function resolveLocation(value) {
    const query = typeof value === "string" ? value.trim() : "";
    if (!query || query.length > 180) throw new LocationError("Enter a locality, city and country or select a map point.");
    const hit = cache.get(query);
    if (hit?.until > Date.now()) return hit.place;
    const point = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(query);
    const base = process.env.PHOTON_URL || "https://photon.komoot.io";
    const url = new URL(point ? "/reverse" : "/api/", base);
    if (point) {
        const [, lat, lon] = point;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new LocationError("Choose a valid point.");
        url.search = new URLSearchParams({ lat, lon, radius: 2, limit: 1, lang: "en" });
    } else {
        url.search = new URLSearchParams({ q: query, limit: 1, lang: "en" });
    }
    let feature;
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error();
        feature = (await response.json()).features?.[0];
    } catch {
        throw new LocationError("Location search is unavailable. Please try again shortly.", 503);
    }
    const info = feature?.properties;
    if (!info?.countrycode) throw new LocationError("We couldn’t find that location. Try a nearby landmark and city.");
    if (info.countrycode.toUpperCase() !== "IN") throw new LocationError(outside, 422);
    if (!point && ["country", "state"].includes(info.type)) throw new LocationError("Choose a more specific location in India.");
    const [lng, lat] = point ? [Number(point[2]), Number(point[1])] : feature.geometry.coordinates;
    const area = [...new Set([info.name, info.street, info.district, info.city || info.county, info.state, info.postcode, "India"].filter(Boolean))].join(", ");
    const shortArea = [info.district || info.city || info.name || info.state, info.postcode].filter(Boolean).join(" ");
    const place = { query, area, shortArea, lat, lng };
    if (cache.size >= 500) cache.delete(cache.keys().next().value);
    cache.set(query, { place, until: Date.now() + 900000 });
    return place;
}

async function addressFrom(body) {
    const place = await resolveLocation(body.selectedPoint || body.location);
    const address = typeof body.address === "string" ? body.address.trim().slice(0, 340) : "";
    if (address.length < 3) throw new LocationError("Enter your building and street.");
    // A reverse lookup may name the nearest road instead of the chosen park or building.
    // Keep the user's label separately. Only the resolved point determines eligibility.
    const label = body.selectedPoint && typeof body.location === "string" && !body.location.startsWith("@")
        ? body.location.trim().slice(0, 180) : "";
    return { ...place, address, locationLabel: label };
}
function formatAddress(place) {
    return [...new Set([place?.address, place?.locationLabel, place?.area, place?.gate].filter(Boolean))].join(", ");
}
async function checkoutAddress(body, member) {
    const saved = body.destination === "home" ? member?.addresses[0]
        : body.destination === "drop" ? member?.drop : null;
    if (saved?.area) return saved;
    if (body.destination === "home" || body.destination === "drop") {
        throw new LocationError("Your saved location changed. Refresh the cart and choose an address again.");
    }
    return addressFrom(body);
}
module.exports = { outside, resolveLocation, addressFrom, checkoutAddress, formatAddress, LocationError };
