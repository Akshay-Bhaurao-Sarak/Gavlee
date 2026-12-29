const { z } = require("zod");

const id = z.string().regex(/^[a-f\d]{24}$/i);
const number = z.union([z.number(), z.string().trim().regex(/^-?\d+(?:\.\d+)?$/)]);
const scalar = z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]);
const fulfillment = z.enum(["delivery", "pickup"]);
const option = z.object({ name: z.string(), price: z.union([number, z.literal("")]) });
const listing = z.object({
    title: z.string().trim().min(1),
    price: number.optional(),
    image: z.string().optional(),
    stock: number.optional(),
    flavourOptions: z.union([option, z.array(option)]).optional(),
}).catchall(scalar).refine(input => {
    if (input.hasFlavours !== "true") return input.price !== undefined && Number(input.price) >= 0;
    const options = [input.flavourOptions].flat();
    return options.some(entry => entry?.name.trim() && entry.price !== "" && Number(entry.price) >= 0);
});

// Keep the original body for checkout idempotency and existing form normalization.
function validate(schema) {
    return (req, res, next) => {
        if (!schema.safeParse(req.body ?? {}).success) {
            return res.status(400).json({ error: "Invalid request fields." });
        }
        next();
    };
}

module.exports = {
    account: validate(z.record(z.string(), scalar)),
    pickup: validate(z.object({ ids: z.array(id).max(500) })),
    location: validate(z.object({ location: z.string().max(256) })),
    address: validate(z.record(z.string(), scalar)),
    order: validate(z.object({
        items: z.array(z.object({
            id, quantity: number, fulfillment: fulfillment.optional(),
            flavour: z.string().nullable().optional(),
        })).min(1).max(50),
        fulfillment: fulfillment.optional(),
        paymentMethod: z.enum(["online", "cod", "pay-at-store"]),
    }).catchall(scalar)),
    payment: validate(z.object({
        razorpayOrderId: z.string().min(1).max(256),
        razorpayPaymentId: z.string().min(1).max(256),
        razorpaySignature: z.string().regex(/^[a-f\d]{64}$/i),
    })),
    product: validate(z.object({ listing })),
    stock: validate(z.object({ stock: number, previous: number })),
    batch: validate(z.object({
        discountPercent: number.optional(), action: z.string().optional(), batch: id.optional(), units: number.optional(),
        code: z.string().optional(), expiry: z.string().optional(),
    })),
};
