const { z } = require("zod");
const eventSchema = z.object({ event: z.string().min(1) });
const crypto = require("node:crypto");
const Order = require("../models/order");

function validSignature(body, signature, secret) {
    if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
    const expected = crypto.createHmac("sha256", secret).update(body).digest();
    return crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

// The order itself is the receipt. A single atomic write records the event and
// places the order, including on standalone MongoDB without transactions.
async function confirmCapture(order, paymentId, eventId) {
    const match = {
        _id: order._id, paymentMethod: "online", razorpayOrderId: order.razorpayOrderId,
        total: order.total,
    };
    const capture = { status: "placed", razorpayPaymentId: paymentId };
    if (eventId) capture.razorpayEventId = eventId;

    try {
        const result = await Order.updateOne(
            { ...match, status: "pending", razorpayPaymentId: null, razorpayEventId: null },
            { $set: capture }
        );
        if (result.modifiedCount) return "placed";

        // Never place an order whose inventory has already been returned.
        const late = await Order.updateOne(
            { ...match, status: "expired", razorpayPaymentId: null },
            { $set: { ...capture, status: "payment-review" } }
        );
        if (late.modifiedCount || await Order.exists({ ...match, status: "payment-review", razorpayPaymentId: paymentId }))
            return "review";

        // Checkout may have won the race. Attach the first signed event without
        // resetting a later fulfillment status or repeating placement actions.
        const paid = { ...match, razorpayPaymentId: paymentId, status: { $ne: "pending" } };
        if (eventId) {
            const receipt = await Order.updateOne(
                { ...paid, razorpayEventId: null },
                { $set: { razorpayEventId: eventId } }
            );
            if (receipt.modifiedCount) return "confirmed";
        }
        return await Order.exists(paid) ? "confirmed" : "conflict";
    } catch (error) {
        // A payment or event already bound to another order cannot be reused.
        if (error.code === 11000) return "conflict";
        throw error;
    }
}

// A signed capture may arrive after the provider created the order but
// before its ID was saved. Require our receipt, notes and original amount.
async function recoverReceipt(payment) {
    const { RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: secret } = process.env;
    const match = { paymentMethod: "online", status: "pending", providerStarted: true, razorpayOrderId: null };
    if (!key || !secret || !/^order_[A-Za-z0-9]+$/.test(payment.order_id) || !await Order.exists(match)) return null;
    const response = await fetch("https://api.razorpay.com/v1/orders/" + payment.order_id, {
        headers: { Authorization: "Basic " + Buffer.from(key + ":" + secret).toString("base64") },
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const receipt = await response.json();
    if (receipt.id !== payment.order_id || receipt.currency !== "INR" || receipt.amount !== payment.amount ||
        typeof receipt.receipt !== "string" || receipt.receipt !== receipt.notes?.gavlee_reference) return null;
    return Order.findOneAndUpdate({ ...match, reference: receipt.receipt, total: payment.amount / 100 },
        { $set: { razorpayOrderId: payment.order_id } }, { returnDocument: "after" });
}

function webhook(connectToDatabase, finishDrop) {
    return async (req, res) => {
        const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
        if (!secret) return res.sendStatus(503);
        if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get("X-Razorpay-Signature"), secret)) {
            return res.sendStatus(400);
        }
        let event;
        try {
            event = JSON.parse(req.body.toString("utf8"));
        } catch {
            return res.sendStatus(400);
        }
        if (!eventSchema.safeParse(event).success) return res.sendStatus(400);
        if (event.event !== "payment.captured") return res.sendStatus(200);

        const eventId = req.get("x-razorpay-event-id");
        const payment = event.payload?.payment?.entity;
        if (!eventId || !/^[^\s,]{1,255}$/.test(eventId) ||
            typeof payment?.order_id !== "string" || !payment.order_id ||
            typeof payment.id !== "string" || !payment.id ||
            payment.status !== "captured" || payment.currency !== "INR" ||
            !Number.isSafeInteger(payment.amount) || payment.amount <= 0) return res.sendStatus(400);

        await connectToDatabase();
        await Order.init();
        const order = await Order.findOne({ razorpayOrderId: payment.order_id, paymentMethod: "online" })
            || await recoverReceipt(payment);
        if (!order) return res.sendStatus(await require("./wallet").credit(payment) ? 200 : 503);
        if (payment.amount !== Math.round(order.total * 100)) return res.sendStatus(409);
        const result = await confirmCapture(order, payment.id, eventId);
        if (result === "conflict") return res.sendStatus(409);
        if (result === "placed" || result === "confirmed") {
            await require("../utils/inventory").commitStock(order);
            await finishDrop(order);
        }
        return res.sendStatus(200);
    };
}

module.exports = { webhook, validSignature, confirmCapture };
