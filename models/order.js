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
        quantity: { type: Number, min: 1, required: true },
        unitPrice: { type: Number, min: 0, required: true },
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
    paymentMethod: { type: String, enum: ["cod", "pay-at-store", "online"], required: true },
    subtotal: { type: Number, required: true },
    gst: { type: Number, required: true },
    shipping: { type: Number, required: true },
    total: { type: Number, required: true },
    status: { type: String, default: "placed" },
    razorpayOrderId: { type: String, index: true },
    // Retain the capture receipt for the lifetime of the order, including late retries.
    razorpayEventId: { type: String, unique: true, sparse: true },
    // Each captured payment can belong to one order. The field is optional for offline payments.
    razorpayPaymentId: { type: String, unique: true, sparse: true },
}, { timestamps: true });

module.exports = mongoose.model("Order", orderSchema);
