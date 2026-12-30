const { Schema, model } = require("mongoose");
const options = { timestamps: true, optimisticConcurrency: true };
const employee = new Schema(
  {
    store: { type: String, index: true },
    name: String,
    phone: String,
    emergency: String,
    address: String,
    role: String,
    joined: String,
    basis: String,
    rate: Number,
    overtime: Number,
    active: { type: Boolean, default: true },
    login: { type: String, unique: true },
    photo: { type: Buffer, select: false },
    photoType: String,
    pin: { type: String, select: false },
    session: { type: String, select: false, index: true },
    expires: Date,
    payout: { type: String, select: false },
  },
  options,
);
const month = new Schema(
  {
    store: String,
    employee: Schema.Types.ObjectId,
    month: String,
    days: [
      {
        date: String,
        shift: String,
        route: String,
        status: String,
        start: String,
        end: String,
        extra: Number,
        deliveries: Number,
        leave: String,
        reason: String,
      },
    ],
    entries: [{ kind: String, amount: Number, note: String, at: Date }],
    paid: Date,
    mode: String,
    slip: {
      basis: String,
      rate: Number,
      units: Number,
      base: Number,
      extra: Number,
      overtime: Number,
      bonus: Number,
      deductions: Number,
      net: Number,
    },
  },
  options,
);
month.index({ store: 1, month: 1, employee: 1 }, { unique: true });
const settings = new Schema(
  {
    _id: String,
    initialized: Boolean,
    name: String,
    branch: String,
    address: String,
    fssai: String,
    gst: String,
    opens: String,
    closes: String,
    permissions: { type: Map, of: [String] },
    holidays: [{ date: String, label: String }],
    notices: [{ text: String, at: Date }],
  },
  options,
);
const proof = new Schema(
  {
    store: String,
    employee: Schema.Types.ObjectId,
    kind: String,
    content: { type: String, select: false },
    type: String,
  },
  options,
);
proof.index({ store: 1, employee: 1, kind: 1 }, { unique: true });
const audit = new Schema({
  store: String,
  actor: String,
  actorId: String,
  event: String,
  target: String,
  at: { type: Date, default: Date.now },
});
audit.index({ store: 1, at: -1 });
module.exports = {
  Employee: model("Employee", employee),
  Ledger: model("PayrollLedger", month),
  Store: model("StoreSettings", settings),
  Proof: model("StaffProof", proof),
  Audit: model("StoreActivity", audit),
};
