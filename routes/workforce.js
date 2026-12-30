const express = require("express");
const crypto = require("node:crypto");
const scrypt = require("node:util").promisify(crypto.scrypt);
const { z } = require("zod");
const {
  Store,
  Employee,
  Ledger,
  Proof,
  Audit,
} = require("../models/workforce");
const calculate = require("../utils/payroll");
const privacy = require("../utils/staffPrivacy");
const allowed = require("../utils/accountOrigin");
const evidence = require("./evidence");
const router = express.Router();
const sections = {
  profile: ["My Profile", "user", "Personal details"],
  staff: ["Staff & Roles", "users", "Directory", "Add staff", "Permissions"],
  shifts: [
    "Attendance & Shifts",
    "calendar-days",
    "Daily log",
    "Shift roster",
    "Leaves & holidays",
    "Overtime",
  ],
  payroll: [
    "Payroll & Advances",
    "wallet",
    "Monthly salaries",
    "Staff khata",
    "Payout history",
  ],
  settings: ["Store Settings", "store", "Store details", "Notice board"],
  activity: ["Activity Log", "clock-rotate-left", "Recent activity"],
};
const roles = ["Cashier", "Helper", "Cold-chain handler", "Delivery rider"];
const rights = ["Schedule", "Leave requests", "Payslips", "Notices"];
const grants = (store, person) => store.permissions?.get(person.role) ?? rights;
const scope = (res) =>
  res.locals.demo || res.app.locals.demo
    ? "sample-" + res.locals.member.id
    : "main";
const today = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const money = (n) =>
  (n / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
const stamp = (d) =>
  d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—";
const id = z.string().regex(/^[a-f0-9]{24}$/);
const date = z.iso.date();
const monthType = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
const text = z.string().trim().min(1).max(160);
const optional = z.string().trim().max(300).default("");
const amount = z
  .string()
  .regex(/^\d{1,8}(\.\d{1,2})?$/)
  .transform((v) => Math.round(Number(v) * 100));
const integer = z
  .string()
  .regex(/^\d{1,4}$/)
  .transform(Number);
const time = z
  .union([z.literal(""), z.iso.time({ precision: -1 })])
  .default("");
const personFields = z.object({
  name: text,
  phone: z.string().regex(/^[+\d ()-]{7,20}$/),
  address: optional,
  emergency: optional,
  joined: date,
  role: z.enum(roles),
  basis: z.enum(["Monthly", "Daily", "Per delivery"]),
  rate: amount,
  overtime: amount,
});
function check(value, message = "Check the submitted fields.") {
  if (!value) throw Object.assign(new Error(message), { workforce: true });
}
async function settings(store) {
  return (await Store.findById(store)) || new Store({ _id: store });
}
async function book(store, employee, month) {
  const filter = { store, employee, month };
  return (await Ledger.findOne(filter)) || new Ledger(filter);
}
function audit(res, event, target = "", actor = res.locals.member) {
  return Audit.create({
    store: actor.store || scope(res),
    actor: actor.name,
    actorId: actor.id,
    event,
    target,
  });
}
function observe(req, res, next) {
  if (
    res.locals.manager &&
    ["POST", "PUT", "DELETE"].includes(req.method) &&
    /^\/(listings|account\/(staff|profile|logout))(\/|$)/.test(req.path)
  ) {
    const action = String(req.body?.action || "");
    const label = /^[a-z-]{1,24}$/i.test(action) ? action : "";
    res.once("finish", () => {
      if (res.statusCode < 400)
        audit(
          res,
          req.method + " " + req.path + " " + label,
          String(req.body?.reference || "").slice(0, 100),
        ).catch(() => console.error("Store audit write failed"));
    });
  }
  next();
}
const common = { sections, roles, rights, grants, calculate, money, stamp };
async function page(req, res) {
  const section = req.params.section;
  if (!Object.hasOwn(sections, section)) return res.sendStatus(404);
  const tab = z.coerce
    .number()
    .int()
    .min(0)
    .max(sections[section].length - 3)
    .parse(req.query.tab ?? 0);
  const day = date.parse(req.query.day ?? today());
  const month = monthType.parse(req.query.month ?? day.slice(0, 7));
  const store = scope(res);
  const offline = res.locals.preview;
  const config = offline ? new Store({ _id: store }) : await settings(store);
  const secure = !offline && !req.app.locals.demo && privacy.enabled;
  const people =
    offline || !["staff", "shifts", "payroll"].includes(section)
      ? []
      : await Employee.find({ store }).sort({ name: 1 });
  const person = req.query.id && people.find((p) => p.id === req.query.id);
  if (req.query.id && !person) return res.sendStatus(404);
  const proofs =
    secure && person
      ? await Proof.find({ store, employee: person._id }).select("kind")
      : [];
  const period = section === "shifts" ? day.slice(0, 7) : month;
  const books =
    offline || !["shifts", "payroll"].includes(section)
      ? []
      : await Ledger.find({ store, month: period });
  const ledger = (p) =>
    books.find((b) => b.employee.equals(p._id)) ||
    new Ledger({ month: period, employee: p._id, store });
  const events =
    section === "activity" && !offline
      ? await Audit.find({ store }).sort({ at: -1 }).limit(150)
      : [];
  const history =
    section === "payroll" && tab === 2 && !offline
      ? await Ledger.find({ store, paid: { $ne: null } })
          .sort({ paid: -1 })
          .limit(100)
      : [];
  const hasPayout =
    secure &&
    person &&
    (await Employee.exists({
      _id: person._id,
      store,
      payout: { $exists: true },
    }));
  res.render("workforce", {
    hasPayout,
    ...common,
    config,
    secure,
    section,
    tab,
    day,
    month,
    people,
    person,
    proofs,
    ledger,
    events,
    history,
    saved: req.query.saved === "1",
    currentDay: today(),
    updatedEmployee: req.query.saved === "1" ? req.query.updated : null,
  });
}
router.use(async (req, res, next) => {
  if (!res.locals.manager) return res.sendStatus(403);
  if (req.method !== "GET" && !allowed(req)) return res.sendStatus(403);
  if (
    req.method === "POST" &&
    req.path.toLowerCase().replace(/\/+$/, "") === "/profile"
  ) {
    const { member } = res.locals;
    if (!["start-shift", "end-shift"].includes(req.body?.action)) return res.sendStatus(403);
    const onDuty = req.body.action === "start-shift";
    if (Boolean(member.onDuty) !== onDuty) {
      member.onDuty = onDuty;
      member.dutyAt = new Date();
      await member.save();
      await audit(res, onDuty ? "Started shift" : "Ended shift");
    }
    return res.redirect(303, "/manage/profile");
  }
  if (req.app.locals.demo)
    await require("../utils/storeFixtures").seedTeam(scope(res));
  next();
});
router.get("/:section", page);
router.get("/staff/:employee/photo", async (req, res) => {
  const person = await Employee.findOne({
    store: scope(res), _id: id.parse(req.params.employee),
  }).select("photoType +photo");
  if (!person?.photo) return res.sendStatus(404);
  res.set("Cache-Control", "private, no-store").type(person.photoType).send(person.photo);
});
router.post("/staff/:employee/photo", evidence.parse, evidence.read, async (req, res) => {
  check(req.photo, "Choose a JPG or PNG photo up to 1 MB.");
  const employee = id.parse(req.params.employee);
  const result = await Employee.updateOne(
    { store: scope(res), _id: employee },
    { $set: { photo: req.photo.data, photoType: req.photo.type }, $inc: { __v: 1 } },
  );
  if (!result.matchedCount) return res.sendStatus(404);
  await audit(res, "Updated employee photo", employee);
  res.redirect(303, "/manage/staff?id=" + employee + "&saved=1");
});
router.get("/staff/:employee/:kind", async (req, res) => {
  if (req.app.locals.demo || !privacy.enabled) return res.sendStatus(403);
  const store = scope(res),
    employee = id.parse(req.params.employee),
    kind = z.enum(["identity", "licence", "payout"]).parse(req.params.kind);
  const item =
    kind === "payout"
      ? await Employee.findOne({ store, _id: employee }).select("+payout")
      : await Proof.findOne({ store, employee, kind }).select("+content");
  if (!(item?.content || item?.payout)) return res.sendStatus(404);
  await audit(res, "Viewed " + kind, employee);
  res.set({
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
  res
    .type(item.type || "text/plain")
    .send(privacy.open(item.content || item.payout, employee + kind));
});
router.post(
  "/proof/:employee/:kind",
  evidence.parse,
  evidence.read,
  async (req, res) => {
    if (req.app.locals.demo || !privacy.enabled) return res.sendStatus(403);
    const store = scope(res),
      employee = id.parse(req.params.employee),
      kind = z.enum(["identity", "licence"]).parse(req.params.kind);
    check(req.photo && (await Employee.exists({ store, _id: employee })));
    await Proof.updateOne(
      { store, employee, kind },
      {
        type: req.photo.type,
        content: privacy.seal(req.photo.data, employee + kind),
      },
      { upsert: true },
    );
    await audit(res, "Uploaded " + kind, employee);
    res.redirect(303, "/manage/staff?id=" + employee + "&saved=1");
  },
);
const digest = (s) => crypto.createHash("sha256").update(s).digest("hex");
async function issuePin(person) {
  const pin = String(crypto.randomInt(10000000, 100000000));
  person.pin = (await scrypt(pin, person.login, 64)).toString("hex");
  person.session = undefined;
  person.expires = undefined;
  person.markModified("session");
  return pin;
}
router.post("/:section", async (req, res) => {
  const store = scope(res),
    b = req.body || {};
  const section = req.params.section;
  const actions = {
    staff: ["add", "edit", "pin", "access", "permissions"],
    settings: ["store", "notice", "remove"],
    shifts: ["roster", "attendance", "leave", "decision", "holiday", "cancel"],
    payroll: ["entry", "pay", "reverse"],
  };
  if (!Object.hasOwn(actions, section) || !actions[section].includes(b.action))
    return res.sendStatus(400);
  const action = b.action;
  const config = await settings(store);
  const params = new URLSearchParams({ saved: "1" });
  const tab = Number(b.tab || 0);
  check(
    Number.isInteger(tab) && tab >= 0 && tab < sections[section].length - 2,
  );
  params.set("tab", tab);
  let target = "",
    pin,
    person;
  if (
    ["store", "notice", "remove", "permissions", "holiday", "cancel"].includes(
      action,
    )
  ) {
    if (action === "store") {
      const hours = z.iso.time({ precision: -1 });
      const { opens, closes } = z.object({ opens: hours, closes: hours }).parse(b);
      config.opens = opens;
      config.closes = closes;
    }
    if (action === "notice")
      config.notices.unshift({ text: text.parse(b.text), at: new Date() });
    if (action === "remove") {
      const notice = config.notices.id(id.parse(b.id));
      check(notice, "This notice has already been removed.");
      notice.deleteOne();
    }
    if (action === "permissions") {
      target = z.enum(roles).parse(b.role);
      if (!config.permissions) config.permissions = {};
      config.permissions.set(
        target,
        rights.filter((_, i) => b["right" + i] === "on"),
      );
    }
    if (action === "holiday") {
      const day = date.parse(b.day);
      check(
        !config.holidays.some((h) => h.date === day),
        "Holiday already exists.",
      );
      config.holidays.push({ date: day, label: text.parse(b.label) });
      params.set("day", day);
    }
    if (action === "cancel") {
      const holiday = config.holidays.id(id.parse(b.id));
      check(holiday, "This holiday has already been removed.");
      params.set("day", holiday.date);
      holiday.deleteOne();
    }
    await config.save();
  } else {
    person =
      action === "add"
        ? new Employee({ store, login: crypto.randomBytes(6).toString("hex") })
        : await Employee.findOne({ store, _id: id.parse(b.employee) });
    check(person, "Employee not found.");
    if (section === "staff") {
      if (["add", "edit"].includes(action)) {
        Object.assign(person, personFields.parse(b));
        if (b.payout) {
          check(!req.app.locals.demo && privacy.enabled);
          person.payout = privacy.seal(
            text.parse(b.payout),
            person.id + "payout",
          );
        }
      }
      if (action === "pin" || action === "add") pin = await issuePin(person);
      if (action === "access") {
        person.active = !person.active;
        person.expires = undefined;
        person.session = undefined;
        person.markModified("session");
      }
      await person.save();
      params.set("id", person.id);
      params.set("tab", 0);
    } else {
      const day = section === "shifts" ? date.parse(b.day) : null;
      const month = monthType.parse(day ? day.slice(0, 7) : b.month);
      const ledger = await book(store, person._id, month);
      check(!ledger.paid, "This month is already paid and locked.");
      if (day) {
        params.set("day", day);
        check(
          person.active && day >= person.joined,
          "Check employee start date and active status.",
        );
        let row = ledger.days.find((d) => d.date === day);
        if (!row) {
          ledger.days.push({ date: day });
          row = ledger.days.at(-1);
        }
        if (action === "roster") {
          row.shift = z
            .enum(["Morning", "Evening", "Weekly off"])
            .parse(b.shift);
          row.route =
            person.role === "Delivery rider" && row.shift !== "Weekly off"
              ? optional.parse(b.route)
              : "";
        }
        if (action === "attendance") {
          check(day <= today(), "Attendance cannot be recorded in advance.");
          row.status = z
            .enum(["Present", "Late", "Half-day", "Absent", "Leave"])
            .parse(b.status);
          row.start = time.parse(b.start);
          row.end = time.parse(b.end);
          check(
            !row.end || (row.start && row.end > row.start),
            "Check-out must follow check-in.",
          );
          row.extra = integer.parse(b.extra || "0");
          row.deliveries = integer.parse(b.deliveries || "0");
          check(row.extra <= 1440);
          if (["Absent", "Leave"].includes(row.status)) {
            row.start = row.end = "";
            row.extra = row.deliveries = 0;
          }
          check(
            row.leave !== "Approved" || row.status === "Leave",
            "This employee has approved leave.",
          );
        }
        if (action === "leave") {
          check(!row.leave && !row.status);
          row.leave = "Pending";
          row.reason = text.parse(b.reason);
        }
        if (action === "decision") {
          check(row.leave === "Pending");
          row.leave = z.enum(["Approved", "Rejected"]).parse(b.decision);
          if (row.leave === "Approved") {
            check(!row.status || row.status === "Leave");
            row.status = "Leave";
          }
        }
      } else {
        params.set("month", month);
        check(
          month >= person.joined.slice(0, 7),
          "Month precedes joining date.",
        );
        if (action === "entry") {
          const entry = z
            .object({
              kind: z.enum([
                "Advance",
                "Dairy credit",
                "Late deduction",
                "Unpaid leave",
                "Other deduction",
                "Bonus",
              ]),
              note: text,
              amount,
            })
            .parse(b);
          check(entry.amount > 0);
          ledger.entries.push({ ...entry, at: new Date() });
        }
        if (action === "reverse") {
          const entry = ledger.entries.id(id.parse(b.entry));
          check(entry);
          target = entry.kind + " " + money(entry.amount);
          entry.deleteOne();
        }
        if (action === "pay") {
          check(
            !ledger.days.some((row) => row.leave === "Pending"),
            "Decide pending leave requests before locking payroll.",
          );
          const slip = calculate(person, ledger);
          check(
            month <= today().slice(0, 7) &&
              slip.net > 0 &&
              String(slip.net) === b.net,
            "Check the month and current positive balance before paying.",
          );
          ledger.slip = slip;
          ledger.paid = new Date();
          ledger.mode = z.enum(["UPI", "Cash", "Bank transfer"]).parse(b.mode);
          target = money(slip.net) + " " + ledger.mode;
        }
      }
      await ledger.save();
      target = [day || month, target].join(" ");
    }
    target = person.name + " (" + person.login + ") " + target;
  }
  await audit(res, section + " · " + action, target);
  if (pin) return res.render("staffPin", { person, pin });
  const returnToEmployee = person && ((section === "shifts" && tab < 2) || section === "payroll");
  if (returnToEmployee) params.set("updated", person.id);
  const anchor = returnToEmployee ? "#employee-" + person.id : "";
  res.redirect(303, "/manage/" + section + "?" + params + anchor);
});
const team = express.Router();
const token = (req) =>
  req.headers.cookie?.match(/(?:^|;\s*)gavleeTeam=([a-f0-9]{64})(?:;|$)/)?.[1];
team.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (req.method === "POST" && !allowed(req)) return res.sendStatus(403);
  next();
});
team.post(
  "/login",
  require("express-rate-limit").rateLimit({ windowMs: 600000, limit: 10 }),
  async (req, res) => {
    const { login, pin } = z
      .object({
        login: z.string().trim().min(1).max(160),
        pin: z.string().regex(/^\d{8}$/),
      })
      .parse(req.body);
    // Ambiguous names must use the unique staff ID. PINs keep their original salt.
    const byId = /^[a-f0-9]{12}$/.test(login);
    const matches = await Employee.find({
      ...(byId ? { login } : { name: login }), active: true, pin: { $exists: true },
    }).select("+pin").limit(2);
    const person = matches.length === 1 ? matches[0] : null;
    const hash = await scrypt(pin, person?.login || login, 64);
    if (
      !person?.pin ||
      !crypto.timingSafeEqual(hash, Buffer.from(person.pin, "hex"))
    )
      return res.status(401).render("team", { person: null, error: true });
    const value = crypto.randomBytes(32).toString("hex");
    person.session = digest(value);
    person.expires = new Date(Date.now() + 8 * 3600000);
    await person.save();
    res.cookie("gavleeTeam", value, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/team",
      maxAge: 8 * 3600000,
    });
    await audit(res, "Staff sign-in", "", person);
    res.redirect(303, "/team");
  },
);
team.use(async (req, res, next) => {
  const value = token(req);
  const person =
    value &&
    (await Employee.findOne({
      session: digest(value),
      expires: { $gt: new Date() },
      active: true,
    }));
  if (!person)
    return res
      .status(req.method === "GET" ? 200 : 401)
      .render("team", { person: null, error: false });
  const config = await settings(person.store);
  Object.assign(res.locals, { person, config, access: grants(config, person) });
  next();
});
team.post("/logout", async (req, res) => {
  await Employee.updateOne(
    { _id: res.locals.person._id, session: digest(token(req)) },
    { $unset: { session: 1, expires: 1 } },
  );
  res.clearCookie("gavleeTeam", { path: "/team" });
  res.redirect(303, "/team");
});
team.post("/leave", async (req, res) => {
  const { person, access } = res.locals;
  if (!access.includes("Leave requests")) return res.sendStatus(403);
  const day = date.parse(req.body.day);
  check(day >= today() && day >= person.joined);
  const ledger = await book(person.store, person._id, day.slice(0, 7));
  let row = ledger.days.find((d) => d.date === day);
  check(
    !ledger.paid && !row?.leave && !row?.status,
    "That date is already recorded.",
  );
  if (!row) {
    ledger.days.push({ date: day });
    row = ledger.days.at(-1);
  }
  row.reason = text.parse(req.body.reason);
  row.leave = "Pending";
  await ledger.save();
  await audit(res, "Requested leave", day, person);
  res.redirect(303, "/team?month=" + ledger.month);
});
team.get("/", async (req, res) => {
  const { person } = res.locals;
  const month = monthType.parse(req.query.month ?? today().slice(0, 7));
  res.render("team", {
    ...common,
    month,
    day: today(),
    ledger: await book(person.store, person._id, month),
  });
});
function errors(error, req, res, next) {
  if (
    error instanceof z.ZodError ||
    error.workforce ||
    error.name === "ValidationError"
  )
    return res
      .status(400)
      .send(
        error.workforce
          ? error.message
          : "Check your dates, required fields and numeric values.",
      );
  if (error.code === 11000 || error.name === "VersionError")
    return res
      .status(409)
      .send("This record changed. Refresh before retrying.");
  next(error);
}
router.use(errors);
team.use(errors);
module.exports = { router, team, sections, observe, page, errors };
