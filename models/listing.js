const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const { data: seedListings } = require("../init/data.js");

const seedFlavoursByTitle = new Map(
    seedListings.filter(listing => listing.hasFlavours).map(listing => [listing.title, listing.flavourOptions])
);

const listingSchema = new Schema({
    title: {
        type: String,
        required: true,
    },
    description: String,
    // Keep the legacy names for older listings. Priced variants use flavourOptions.
    flavours: [String],
    flavourOptions: [{
        name: { type: String, trim: true },
        price: { type: Number, min: 0 },
    }],
    hidden: Boolean,
    hasFlavours: Boolean,
    // A product stays delivery-only until the vendor enables pickup.
    storePickup: { type: Boolean, default: false },
    image: String,
    price: String,
    stock: { type: Number, default: 0, min: 0, validate: value => Number.isSafeInteger(value * 2) },
    discarded: { type: Number, default: 0 },
    batches: [{
        code: { type: String, required: true },
        discountPercent: { type: Number, min: 0, max: 50, default: 0 },
        units: { type: Number, min: 0, required: true },
        expiresAt: { type: Date, required: true },
    }],
    stockHolds: { type: [Schema.Types.ObjectId], default: undefined, select: false },
    Nutrients: String,
    bestBefore: { type: String, trim: true },
});

listingSchema.methods.getFlavourOptions = function () {
    const savedOptions = (this.flavourOptions || []).filter(option => option?.name);
    if (savedOptions.length) return savedOptions;

    const savedNames = (this.flavours || []).filter(Boolean);
    if (savedNames.length) return savedNames.map(name => ({ name, price: this.price }));

    // Older database records can use the seed names at their current catalog price.
    if (this.hasFlavours === false) return [];
    const seedOptions = seedFlavoursByTitle.get(this.title?.trim().toUpperCase()) || [];
    return seedOptions.map(({ name }) => ({ name, price: this.price }));
};

const Listing = mongoose.model("Listing", listingSchema);
module.exports = Listing;
