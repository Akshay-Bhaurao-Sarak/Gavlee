const mongoose = require("mongoose");

const schema = new mongoose.Schema({
    account: { type: mongoose.Schema.Types.ObjectId, ref: "Account", required: true },
    month: { type: String, required: true },
    deliveries: { type: Number, required: true },
    paidPaise: { type: Number, required: true, validate: Number.isSafeInteger },
    creditPaise: { type: Number, required: true, validate: Number.isSafeInteger },
}, { timestamps: true });

schema.index({ account: 1, month: -1 }, { unique: true });
module.exports = mongoose.model("MilkCashback", schema);
