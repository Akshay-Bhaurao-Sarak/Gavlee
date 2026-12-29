const mongoose = require("mongoose");

const orderSchema = new mongoose.Schema({
    account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", index: true },
    reference: { type: String, required: true, unique: true },
    // Store the item details as they were at checkout so catalog edits preserve order history.
    items: [{
        listing: { type: mongoose.Schema.Types.ObjectId, ref: "Listing", required: true },
        title: { type: String, required: true },
        image: String,
        flavour: String,
        fulfillment: { type: String, enum: ["delivery", "pickup"] },
        quantity: { type: Number, min: 0.5, required: true },
        discountPaise: Number,
        unitPrice: { type: Number, min: 0, required: true },
    }],
    allocations: [{
        listing: mongoose.Schema.Types.ObjectId, batch: mongoose.Schema.Types.ObjectId,
        discountPercent: Number, code: String, units: Number, expiresAt: Date,
    }],
    customer: {
        name: { type: String, required: true },
        phone: { type: String, default: "" },
        email: String,
    },
    fulfillment: { type: String, enum: ["delivery", "pickup", "mixed"], required: true },
    address: { type: String, default: "" },
    temporaryDrop: mongoose.Schema.Types.ObjectId,
    deliveryPoint: { lat: Number, lng: Number },
    paymentMethod: { type: String, enum: ["cod", "pay-at-store", "online", "wallet"], required: true },
    discountPaise: Number,
    subtotal: { type: Number, required: true },
    gst: { type: Number, required: true },
    shipping: { type: Number, required: true },
    total: { type: Number, required: true },
    status: { type: String, default: "placed" },
    rider: String,
    paymentNote: String,
    refundId: String, refundState: String, remedy: String, creditPaise: Number,
    handledBy: mongoose.Schema.Types.ObjectId,
    milkDay: String,
    // Snapshot eligibility at debit time, independent of later plan changes.
    cashbackBasePaise: { type: Number, min: 1, validate: Number.isSafeInteger },
    cashbackPending: Boolean,
    checkoutKey: { type: String, unique: true, sparse: true },
    checkoutHash: String,
    nextCheck: Date,
    reservationUntil: Date,
    releasedAt: Date,
    providerStarted: Boolean,
    razorpayOrderId: { type: String, index: true },
    // Retain the capture receipt for the lifetime of the order, including late retries.
    razorpayEventId: { type: String, unique: true, sparse: true },
    // Each captured payment can belong to one order. The field is optional for offline payments.
    razorpayPaymentId: { type: String, unique: true, sparse: true },
}, { timestamps: true });

orderSchema.index({ status: 1, createdAt: 1 });
orderSchema.index({ nextCheck: 1, createdAt: 1 }, { partialFilterExpression: { paymentMethod: "online", status: "pending" } });
orderSchema.index({ milkDay: 1, account: 1 }, { partialFilterExpression: { cashbackPending: true } });
orderSchema.index({ account: 1, milkDay: 1 }, {
    unique: true, partialFilterExpression: { milkDay: { $type: "string" } },
});

module.exports = mongoose.model("Order", orderSchema);
