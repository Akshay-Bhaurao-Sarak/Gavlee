// Reference packs for the demo table only. Never used for stock or fulfillment.
const manufactured = "30 December 2026";
const packs = new Map([
    ["COW MILK", [2, "days", "https://dudhsagardairy.coop/dairy/products/amul-cow-milk-2/"]],
    ["MILK POWDER", [12, "months", "https://www.heritagefoods.in/skimmed-milk-powder"]],
    ["GHEE", [9, "months", "https://dudhsagardairy.coop/dairy/products/amul-ghee/"]],
    ["CURD", [7, "days", "https://www.rajkotunion.coop/index.php?file=st-CurdProbioticDahi"]],
    ["LASSI", [8, "days", "https://rajkotunion.coop/index.php/pdf/index.php?file=st-LassiProbioticLassi"]],
    ["ICE CREAMS", [12, "months", "https://dudhsagardairy.coop/dairy/products/amul-tricone-vanilla/"]],
    ["CONDENSED MILK", [270, "days", "https://www.jiomart.com/product/nestle-milkmaid-condensed-milk-380-g-tin-mffn1k-7524130/"]],
    ["BUTTER", [12, "months", "https://www.ncdfiemarket.com/wp-content/uploads/2018/10/Butter-Salted-.pdf"]],
    ["BUTTER MILK", [5, "days", "https://dudhsagardairy.coop/dairy/products/amul-masala-buttermilk/"]],
    ["AMARAKHAND", [2, "months", "https://www.suruchidairy.com/Products-Amrakhand.php"]],
    ["PANNER", [7, "days", "https://www.nddb.coop/services/ppd/dairyproducts/paneer"]],
    ["SHRIKHAND", [40, "days", "https://www.nddb.coop/services/ppd/dairyproducts/fermented"]],
    ["WHEY", [24, "months", "https://www.optimumnutrition.co.in/products/gold-standard-100-whey-protein-powder-vanilla-ice-cream-1118910"]],
    ["WHIPPED CREAM", [6, "months", "https://www.zepto.com/pn/Amul-Whipping-Cream/pvid/02912b90-08bf-472b-9b5f-994168728858"]],
]);
for (const [alias, title] of Object.entries({
    PANEER: "PANNER", AMRAKHAND: "AMARAKHAND", BUTTERMILK: "BUTTER MILK", "ICE CREAM": "ICE CREAMS",
})) packs.set(alias, packs.get(title));

const format = new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata",
});
function estimate(title) {
    const pack = packs.get(title.trim().toUpperCase());
    if (!pack) return null;
    const [count, unit, source] = pack;
    const date = new Date("2026-12-30T00:00:00Z");
    if (unit === "days") date.setUTCDate(date.getUTCDate() + count);
    else {
        // Cap at the last day of shorter months, including February.
        const day = date.getUTCDate();
        date.setUTCMonth(date.getUTCMonth() + count + 1, 0);
        date.setUTCDate(Math.min(day, date.getUTCDate()));
    }
    return { expiry: format.format(date), source, duration: count + " " + unit };
}
module.exports = { manufactured, estimate, format };
