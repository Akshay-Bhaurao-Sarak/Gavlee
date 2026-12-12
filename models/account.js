const mongoose = require("mongoose");

const addressSchema = new mongoose.Schema({
    label: String, address: String, gate: String,
    query: String, locationLabel: String, area: String, shortArea: String, lat: Number, lng: Number,
});
const { formatAddress } = require("../utils/location");
const schema = new mongoose.Schema({
    name: { type: String, required: true, maxlength: 70 },
    email: { type: String, unique: true, required: true, maxlength: 254 },
    phone: String,
    passwordHash: { type: String, required: true, select: false },
    session: { type: String, index: true, select: false },
    expires: Date,
    role: { type: String, enum: ["customer", "staff", "admin"], default: "customer" },
    sms: Boolean,
    whatsapp: Boolean,
    addresses: [addressSchema],
    drop: addressSchema,
    milk: { frequency: String, litres: Number, start: String, paused: Boolean },
    balancePaise: { type: Number, default: 0 },
    methods: [String],
    reports: [{ issue: String, details: String, created: Date, resolved: Boolean }],
}, { timestamps: true, optimisticConcurrency: true });

schema.virtual("isStaff").get(function () {
    return ["staff", "admin"].includes(this.role);
});
schema.virtual("deliveryAddress").get(function () {
    const place = this.addresses[0];
    return formatAddress(place);
});
module.exports = mongoose.model("Account", schema);
