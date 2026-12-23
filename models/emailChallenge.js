const mongoose = require("mongoose");

// One pending attempt per email. Expiration is also enforced during verification.
module.exports = mongoose.model("EmailChallenge", new mongoose.Schema({
    _id: String,
    browser: { type: String, index: true },
    proof: String,
    attempts: Number,
    expires: { type: Date, expires: 0 },
    sent: Date,
    account: mongoose.Schema.Types.ObjectId,
    passwordHash: String,
    registration: mongoose.Schema.Types.Mixed,
}));
