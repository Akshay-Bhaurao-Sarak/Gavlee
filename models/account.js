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
    hasPhoto: Boolean,
    onDuty: Boolean, dutyAt: Date,
    passwordHash: { type: String, required: true, select: false },
    session: { type: String, index: true, select: false },
    expires: Date,
    resetDigest: { type: String, select: false, index: true, sparse: true },
    resetExpires: { type: Date, select: false },
    role: { type: String, enum: ["customer", "staff", "admin"], default: "customer" },
    sms: Boolean,
    whatsapp: Boolean,
    addresses: [addressSchema],
    drop: addressSchema,
    milk: {
        period: String, inactive: Boolean, frequency: String, litres: Number, start: String, paused: Boolean,
        skipDates: [String], automatic: Boolean, monthly: Boolean, product: mongoose.Schema.Types.ObjectId, ratePaise: Number,
    },
    // Keep the last run when a plan is cancelled or edited on delivery day.
    milkRun: {
        day: String, attempts: Number, status: String, reason: String, nextAttempt: Date,
        reference: String, amountPaise: Number,
    },
    balancePaise: { type: Number, default: 0 },
    methods: [String],
    demoMilkInitialized: Boolean,
    walletPayments: [{ _id: false, orderId: String, amount: Number, paymentId: String, creditedAt: Date }],
    reports: [{
        replies: [{ author: { type: String, enum: ["manager", "customer"], default: "manager" }, text: String, sent: Date }],
        evidence: Boolean, reference: String, resolution: String, issue: String, details: String, created: Date, resolved: Boolean }],
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ "milk.automatic": 1, "milk.start": 1 });

schema.virtual("isStaff").get(function () {
    return ["staff", "admin"].includes(this.role);
});
schema.virtual("deliveryAddress").get(function () {
    const place = this.addresses[0];
    return formatAddress(place);
});
module.exports = mongoose.model("Account", schema);
