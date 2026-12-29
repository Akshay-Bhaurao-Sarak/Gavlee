const Account = require("../models/account");
const { rateLimit } = require("express-rate-limit");
const { randomUUID } = require("node:crypto");

async function provider(path, body) {
    const credentials = process.env.RAZORPAY_KEY_ID + ":" + process.env.RAZORPAY_KEY_SECRET;
    const response = await fetch("https://api.razorpay.com/v1/" + path, {
        method: body ? "POST" : "GET",
        headers: { Authorization: "Basic " + Buffer.from(credentials).toString("base64"), "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    return response.ok ? response.json() : null;
}

// Match and credit the same pending receipt in one atomic document write.
async function credit(payment, accountId) {
    const { order_id: orderId, id: paymentId, amount } = payment;
    if (payment.status !== "captured" || payment.currency !== "INR" ||
        !Number.isSafeInteger(amount) || amount <= 0 || !paymentId || !orderId) return false;
    const owner = accountId ? { _id: accountId } : {};
    const receipt = { orderId, amount };
    const result = await Account.updateOne({
        ...owner, walletPayments: { $elemMatch: { ...receipt, paymentId: null } },
    }, {
        $inc: { balancePaise: amount, __v: 1 },
        $set: { "walletPayments.$.paymentId": paymentId, "walletPayments.$.creditedAt": new Date() },
    });
    return result.modifiedCount === 1 || Boolean(await Account.exists({
        ...owner, walletPayments: { $elemMatch: { ...receipt, paymentId } },
    }));
}

function install(router) {
    router.post("/wallet/:step", rateLimit({ windowMs: 60000, limit: 20 }), async (req, res) => {
        const { member } = res.locals;
        const { RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: secret } = process.env;
        if (member.isStaff || !key || !secret || (req.app.locals.demo && !key.startsWith("rzp_test_")))
            return res.status(503).json({ error: "Wallet checkout is unavailable." });
        const { amount, razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
        if (req.params.step === "create") {
            if (typeof amount !== "string" || !/^\d{1,5}(\.\d{1,2})?$/.test(amount) || Number(amount) < 1)
                return res.status(400).json({ error: "Enter ₹1 to ₹99,999.99." });
            const paise = Math.round(Number(amount) * 100);
            const order = await provider("orders", { amount: paise, currency: "INR", receipt: randomUUID(), notes: { purpose: "wallet" } });
            if (!order?.id || order.amount !== paise || order.currency !== "INR") return res.sendStatus(502);
            await Account.updateOne({ _id: member._id }, { $push: { walletPayments: { orderId: order.id, amount: paise } } });
            return res.json({ key, order_id: order.id, amount: paise, currency: "INR" });
        }
        if (req.params.step !== "verify" || typeof paymentId !== "string" || !/^pay_\w+$/.test(paymentId) ||
            !member.walletPayments.some(row => row.orderId === orderId) ||
            !require("./razorpay").validSignature(orderId + "|" + paymentId, signature, secret)) return res.sendStatus(400);
        const payment = await provider("payments/" + paymentId);
        if (payment?.id !== paymentId || payment.order_id !== orderId || !await credit(payment, member._id))
            return res.status(409).json({ error: "Capture pending. Keep payment ID " + paymentId + " and check your balance before retrying." });
        res.json({ credited: true });
    });
}
module.exports = { install, credit };
