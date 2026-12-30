const express = require("express");
const mongoose = require("mongoose");
const Evidence = mongoose.model("TicketEvidence", new mongoose.Schema({
    type: String, data: Buffer,
}));
const Avatar = mongoose.model("AccountPhoto", new mongoose.Schema({ type: String, data: Buffer }));
const parse = express.raw({ type: "multipart/form-data", limit: "1050kb", inflate: false });
async function read(req, res, next) {
    if (!req.is("multipart/form-data")) return next();
    try {
        const form = await new Response(req.body, { headers: { "Content-Type": req.get("content-type") } }).formData();
        req.body = {};
        for (const field of ["issue", "reference", "details"]) {
            const value = form.get(field) ?? "";
            if (typeof value !== "string" || value.length > 4096) return res.sendStatus(400);
            req.body[field] = value;
        }
        const file = form.get("photo");
        if (file?.size) {
            if (file.size > 1024 * 1024) return res.status(413).send("Choose a photo up to 1 MB.");
            const data = Buffer.from(await file.arrayBuffer());
            const header = data.subarray(0, 8).toString("hex");
            const type = header === "89504e470d0a1a0a" ? "image/png" : header.startsWith("ffd8ff") ? "image/jpeg" : null;
            if (!type || file.type !== type) return res.status(400).send("Choose a JPEG or PNG photo.");
            req.photo = { type, data };
        }
    } catch { return res.sendStatus(400); }
    next();
}
async function show(req, res) {
    const id = req.params.id;
    if (!/^[a-f0-9]{24}$/.test(id)) return res.sendStatus(404);
    const member = res.locals.member;
    if (!member.isStaff && !member.reports.id(id)?.evidence) return res.sendStatus(403);
    const photo = await Evidence.findById(id);
    return sendPhoto(res, photo);
}
function sendPhoto(res, photo) {
    if (!photo) return res.sendStatus(404);
    res.set({ "Content-Security-Policy": "default-src 'none'; sandbox", "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store", "Content-Type": photo.type }).send(photo.data);
}
async function save(member, report, photo) {
    const ticket = member.reports.create({ ...report, evidence: Boolean(photo) });
    await ticket.validate();
    if (photo) await Evidence.create({ _id: ticket._id, ...photo });
    // Append without replacing concurrent profile changes or other tickets.
    const result = await member.updateOne({ $push: { reports: ticket.toObject() }, $inc: { __v: 1 } });
    if (!result.matchedCount) {
        if (photo) await Evidence.deleteOne({ _id: ticket._id });
        throw new Error("Ticket account no longer exists");
    }
    return ticket.id;
}
async function avatar(req, res) {
    if (!/^[a-f0-9]{24}$/.test(req.params.id)) return res.sendStatus(404);
    const member = res.locals.member;
    if (!member.isStaff && member.id !== req.params.id) return res.sendStatus(403);
    return sendPhoto(res, await Avatar.findById(req.params.id));
}
async function uploadAvatar(req, res) {
    if (!req.photo) return res.status(400).send("Select a JPEG or PNG photo.");
    const member = res.locals.member;
    await Avatar.updateOne({ _id: member._id }, { $set: req.photo }, { upsert: true });
    await member.updateOne({ hasPhoto: true });
    res.redirect(303, "/account/profile?saved=1");
}
async function deleteAvatar(req, res) {
    const { member } = res.locals;
    await Avatar.deleteOne({ _id: member._id });
    await member.updateOne({ hasPhoto: false });
    res.redirect(303, "/account/profile?saved=1");
}
module.exports = { deleteAvatar, parse, read, show, save, avatar, uploadAvatar };
