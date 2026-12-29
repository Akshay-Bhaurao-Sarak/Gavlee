// Only used in the isolated role-switching database. Never replace edited records.
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const Order = require("../models/order");
const Listing = require("../models/listing");
const Account = require("../models/account");
const { Employee, Ledger, Store } = require("../models/workforce");
const calculate = require("./payroll");

const manager = {
  name: "Sandeep Deshmukh",
  phone: "+91 00000 41001",
  onDuty: true,
};
const customers = [
  [
    "Vaishali Patil",
    "Missed delivery",
    "Our morning milk did not reach the Aundh stop today. Could you check with the rider?",
  ],
  [
    "Pranav Joshi",
    "Wrong item",
    "I collected toned milk instead of full cream at the Kothrud counter. Can I exchange the unopened pouch?",
  ],
  [
    "Mrunal Kulkarni",
    "Spoiled milk",
    "The milk split when heated this morning. I still have the packet and batch number.",
  ],
  [
    "Nilesh More",
    "Missing crate",
    "The empty crate collected from our tea stall on Karve Road is still showing as outstanding.",
  ],
  [
    "Kavita Iyer",
    "General enquiry",
    "Can I increase my daily milk delivery from 500 ml to 1 litre starting next week?",
  ],
];
const team = [
  ["Aditi Kulkarni", "Cashier", "Monthly", 23500, "Kothrud"],
  ["Rohit Pawar", "Cashier", "Monthly", 22000, "Warje"],
  ["Meera Jadhav", "Helper", "Daily", 650, "Shivajinagar"],
  ["Amol Shinde", "Helper", "Daily", 625, "Pashan"],
  ["Sakshi Kale", "Cold-chain handler", "Monthly", 25500, "Bavdhan"],
  ["Imran Shaikh", "Cold-chain handler", "Monthly", 26000, "Khadki"],
  ["Omkar Gaikwad", "Delivery rider", "Per delivery", 22, "Baner – Balewadi"],
  ["Ravi Yadav", "Delivery rider", "Per delivery", 24, "Kothrud – Karve Nagar"],
  ["Pooja Nair", "Delivery rider", "Per delivery", 23, "Aundh – Pashan"],
  ["Vikas Chavan", "Delivery rider", "Per delivery", 25, "Warje – Bavdhan"],
  ["Sneha More", "Helper", "Monthly", 18500, "Erandwane"],
  ["Kiran Bhosale", "Cashier", "Daily", 820, "Deccan"],
];
function guard() {
  if (!mongoose.connection.name?.endsWith("_demo"))
    throw Error("Requires isolated store database");
}
async function seedCustomers() {
  guard();
  await Account.bulkWrite(
    customers.map(([name, issue, details], i) => {
      const email = "pune-customer-" + i + "@example.invalid";
      return {
        updateOne: {
          filter: { email },
          update: {
            $setOnInsert: {
              email,
              name,
              phone: "+91 00000 4300" + i,
              role: "customer",
              passwordHash: crypto.randomBytes(64).toString("hex"),
              reports: [
                {
                  issue,
                  details,
                  created: new Date(Date.now() - (i + 1) * 3600000),
                  resolved: false,
                },
              ],
            },
          },
          upsert: true,
          timestamps: false,
        },
      };
    }),
  );
  await Account.updateOne(
    { email: "pune-customer-4@example.invalid", "reports.details": "Can I move my Baner delivery to the evening route from next week?" },
    { $set: { "reports.$.details": customers[4][2] } },
  );
  await seedPlansAndPayments();
}
// Backfill only the five reserved customer profiles created by older installs.
async function seedPlansAndPayments() {
  const emails = customers.map(
    (_, i) => "pune-customer-" + i + "@example.invalid",
  );
  const plans = [
    ["Parihar Chowk, Aundh", 1, "Daily", -64, true],
    ["Paud Road, Kothrud", 1.5, "Alternate days", -19, false],
    ["Model Colony, Shivajinagar", 2, "Daily", -41, true],
    ["Karve Road, Erandwane", 2.5, "Daily", -102, false],
    ["Baner Road, Baner", 0.5, "Alternate days", -3, true],
  ];
  const now = Date.now();
  const day = (offset) =>
    new Date(now + offset * 86400000).toLocaleDateString("sv-SE", {
      timeZone: "Asia/Kolkata",
    });
  const product =
    (await Listing.findOne({ title: "COW MILK" })
      .select("title price image")
      .lean()) || (await Listing.findOne().select("title price image").lean());
  const updates = [
    {
      updateOne: {
        filter: {
          email: emails[2],
          name: { $in: ["Farah Shaikh", "Farah Sheikh"] },
        },
        update: { $set: { name: customers[2][0] } },
      },
    },
  ];
  plans.forEach(([address, litres, frequency, offset, automatic], i) => {
    const filter = { email: emails[i], role: "customer" };
    const period = ["Monthly", "Weekly", "Yearly", "Monthly", "Weekly"][i];
    const milk = {
      period,
      inactive: i === 3,
      litres,
      frequency,
      start: day(offset),
      paused: i === 2,
      automatic,
      monthly: automatic,
      skipDates: i === 0 ? [day(3), day(4)] : [],
    };
    if (product && automatic) {
      milk.product = product._id;
      milk.ratePaise = Math.round(product.price * 100);
    }
    updates.push(
      {
        updateOne: {
          filter: { ...filter, "milk.period": { $exists: false }, "milk.frequency": frequency, "milk.litres": i === 3 ? 4 : litres },
          update: { $set: { "milk.period": period, "milk.inactive": i === 3, "milk.litres": litres,
            ...(i === 4 ? { "milk.start": day(offset) } : {}) } },
        },
      },
      {
        updateOne: {
          filter: { ...filter, "milk.frequency": { $exists: false } },
          update: { $set: { milk } },
        },
      },
      {
        updateOne: {
          filter: { ...filter, "addresses.0": { $exists: false } },
          update: {
            $set: {
              addresses: [
                {
                  label: i === 3 ? "Shop" : "Home",
                  address,
                  area: "Pune, Maharashtra",
                },
              ],
            },
          },
        },
      },
    );
  });
  await Account.bulkWrite(updates);
  if (!product) return;
  const accounts = await Account.find({ email: { $in: emails } }).select(
    "name email phone addresses",
  );
  const cases = [
    [
      0,
      "online",
      "refunded",
      "Completed",
      "Delivery cancelled before dispatch",
      3,
      92,
    ],
    [
      1,
      "online",
      "cancelled",
      "In progress",
      "Duplicate charge under bank processing",
      2,
      26,
    ],
    [
      2,
      "online",
      "payment-review",
      "Awaiting review",
      "Payment received after checkout expired",
      4,
      2,
    ],
    [
      3,
      "online",
      "cancelled",
      "Not initiated",
      "Store unable to fulfil the requested quantity",
      8,
      7,
    ],
    [
      4,
      "online",
      "cancelled",
      "Failed",
      "Bank rejected the refund. Follow-up required",
      1,
      35,
    ],
    [1, "pay-at-store", "completed", "", "", 3, 46],
    [3, "cod", "completed", "", "", 6, 52],
    [0, "wallet", "completed", "", "", 1, 19],
    [4, "online", "completed", "", "", 2, 12],
    [2, "online", "refunded", "Completed", "Incorrect quantity billed", 5, 148],
  ];
  const writes = cases.map(
    (
      [index, paymentMethod, status, refundState, paymentNote, quantity, hours],
      i,
    ) => {
      const customer = accounts.find((a) => a.email === emails[index]);
      const reference = "PUN-KOT-" + (8101 + i);
      const fulfillment =
        paymentMethod === "pay-at-store" ? "pickup" : "delivery";
      const createdAt = new Date(now - hours * 3600000);
      const subtotal = quantity * product.price;
      const data = {
        reference,
        createdAt,
        updatedAt: createdAt,
        account: customer._id,
        customer: { name: customer.name, phone: customer.phone },
        fulfillment,
        address: fulfillment === "pickup" ? "" : customer.deliveryAddress,
        items: [
          {
            listing: product._id,
            title: product.title,
            image: product.image,
            unitPrice: product.price,
            quantity,
            fulfillment,
          },
        ],
        subtotal,
        total: subtotal,
        gst: 0,
        shipping: 0,
        paymentMethod,
        status,
        paymentNote,
        refundState: refundState || undefined,
      };
      return {
        updateOne: {
          filter: { reference },
          update: { $setOnInsert: data },
          upsert: true,
          timestamps: false,
        },
      };
    },
  );
  await Order.bulkWrite(writes);
}
const iso = (d) => d.toISOString().slice(0, 10);
async function seedTeam(store) {
  guard();
  if (!store.startsWith("sample-")) throw Error("Invalid store");
  if (await Store.exists({ _id: store, initialized: true })) return;
  const now = new Date(Date.now() + 19800000);
  const today = iso(now);
  const before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  const employees = team.map(([name, role, basis, rate, area], i) => {
    const hash = crypto
      .createHash("sha256")
      .update(store + ":" + i)
      .digest("hex");
    return new Employee({
      _id: hash.slice(0, 24),
      store,
      name,
      phone: "+91 00000 42" + String(i + 1).padStart(3, "0"),
      address: area + ", Pune, Maharashtra",
      role,
      basis,
      rate: rate * 100,
      overtime: (95 + i * 5) * 100,
      joined: "2024-" + String(i + 1).padStart(2, "0") + "-05",
      login: hash.slice(24, 36),
    });
  });
  await Employee.bulkWrite(
    employees.map((p) => ({
      updateOne: {
        filter: { _id: p._id, store },
        update: { $setOnInsert: p.toObject() },
        upsert: true,
        timestamps: false,
      },
    })),
  );
  const writes = [];
  for (const [i, p] of employees.entries()) {
    for (const end of [before, now]) {
      const month = iso(end).slice(0, 7),
        paid = end === before;
      const ledger = new Ledger({ store, employee: p._id, month });
      for (let n = 1; n <= end.getUTCDate(); n++) {
        const date = month + "-" + String(n).padStart(2, "0"),
          morning = i % 2 === 0;
        const off = (i + n) % 7 === 0;
        const row = {
          date,
          shift: off ? "Weekly off" : morning ? "Morning" : "Evening",
        };
        if (!off) {
          if (p.role === "Delivery rider") row.route = team[i][4];
          if (date < today) {
            row.status = (i + n) % 13 === 0 ? "Late" : "Present";
            row.start =
              (morning ? "05" : "16") + (row.status === "Late" ? ":15" : ":00");
            row.extra = (i + n) % 5 === 0 ? 30 : 0;
            row.end = (morning ? "11" : "21") + (row.extra ? ":30" : ":00");
            row.deliveries = row.route ? 16 + ((i + n) % 12) : 0;
          }
        }
        ledger.days.push(row);
      }
      if (paid) {
        ledger.slip = calculate(p, ledger);
        ledger.mode = i % 2 ? "UPI" : "Bank transfer";
        ledger.paid = before;
      } else if (i < 3)
        ledger.entries.push({
          kind: ["Advance", "Dairy credit", "Bonus"][i],
          amount: [150000, 8500, 50000][i],
          note: ["Salary advance", "Milk and curd", "Shift coverage"][i],
          at: new Date(),
        });
      if (!paid && i === 3)
        ledger.days
          .at(-1)
          .set({ leave: "Pending", reason: "Family appointment" });
      writes.push({
        updateOne: {
          filter: { store, employee: p._id, month },
          update: { $setOnInsert: ledger.toObject() },
          upsert: true,
          timestamps: false,
        },
      });
    }
  }
  await Ledger.bulkWrite(writes);
  await Store.updateOne(
    { _id: store },
    {
      $setOnInsert: {
        name: "Gavlee Dairy",
        branch: "PUN-KOT-01",
        address: "Paud Road, Kothrud, Pune, Maharashtra",
        opens: "05:00",
        closes: "21:00",
        notices: [
          {
            text: "Record cooler temperatures before the first milk delivery.",
            at: new Date(),
          },
        ],
      },
      $set: { initialized: true },
    },
    { upsert: true },
  );
}
module.exports = { manager, seedCustomers, seedTeam };
