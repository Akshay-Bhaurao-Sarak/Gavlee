const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const mongoose = require("mongoose");
const { once } = require("node:events");
const calculate = require("../utils/payroll");

test("Pay uses paise, half-days, per-delivery counts and paid snapshots", () => {
  const ledger = {
    days: [
      { status: "Half-day", extra: 30, deliveries: 4 },
      { status: "Absent", deliveries: 8 },
      { status: "Late", deliveries: 1 },
    ],
    entries: [
      { kind: "Dairy credit", amount: 1000 },
      { kind: "Bonus", amount: 500 },
    ],
  };
  const p = { basis: "Daily", rate: 40000, overtime: 10000 };
  assert.equal(calculate(p, ledger).net, 64500);
  p.basis = "Per delivery";
  assert.equal(calculate(p, ledger).net, 204500);
  p.basis = "Monthly";
  ledger.slip = calculate(p, ledger);
  ledger.paid = new Date();
  p.rate = 90000;
  assert.equal(calculate(p, ledger).net, 44500);
});
test("Manager workspace and isolated employee login", async (t) => {
  process.env.AUTH_MODE = "live";
  process.env.STAFF_DATA_KEY = randomBytes(32).toString("hex");
  process.env.MONGODB_URI =
    "mongodb://127.0.0.1:" + (process.env.GAVLEE_TEST_PORT || 27017);
  const database = "gavlee_test_" + randomUUID();
  require("../database-config").databaseName = database;
  const app = require("../app");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    if (mongoose.connection.name === database)
      await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  async function visit(path, body, status = body ? 303 : 200) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { cookie },
      body: body instanceof FormData ? body : body && new URLSearchParams(body),
      redirect: "manual",
    });
    const html = await response.text();
    assert.equal(response.status, status, path + " " + html.slice(0, 150));
    if (response.headers.has("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return html;
  }
  await visit("/manage/staff", null, 403);
  const Account = require("../models/account");
  const { Employee, Ledger } = require("../models/workforce");
  const token = randomBytes(32).toString("hex");
  const user = await Account.create({
    name: "Manager",
    email: "manager@example.test",
    role: "customer",
    passwordHash: "unused",
    session: createHash("sha256").update(token).digest("hex"),
    expires: new Date(Date.now() + 600000),
  });
  const manager = "gavleeSession=" + token;
  cookie = manager;
  await visit("/manage/payroll", null, 403);
  await visit("/manage/staff", { action: "add" }, 403);
  user.role = "staff";
  await user.save();
  const day = new Date(Date.now() + 19800000).toISOString().slice(0, 10),
    month = day.slice(0, 7);
  const later = new Date(Date.now() + 86400000 * 35 + 19800000)
    .toISOString()
    .slice(0, 10);
  const post = (section, action, fields = {}, status = 303) =>
    visit("/manage/" + section, { action, ...fields }, status);
  await post("profile", "duty", { state: "on" }, 403);
  await post(
    "profile",
    "profile",
    { name: "Changed", phone: "9876543210" },
    403,
  );
  await visit(
    "/account/profile",
    { accountSection: "details", name: "Changed" },
    403,
  );
  await visit("/account/profile/photo", new FormData(), 403);
  const profile = await visit("/manage/profile");
  assert.match(profile, /Off duty/);
  assert.doesNotMatch(
    profile,
    /Security &amp; login|Save profile|Update photo|Check in/,
  );
  assert.equal((await Account.findById(user._id)).name, "Manager");
  await post("settings", "store", {
    name: "Test Store",
    branch: "Pune",
    opens: "05:00",
    closes: "21:00",
  });
  const branch = await require("../models/workforce").Store.findById("main");
  assert.equal(branch.name, undefined);
  assert.equal(branch.branch, undefined);
  assert.equal(branch.opens, "05:00");
  await post("settings", "store", { opens: "25:00", closes: "22:00" }, 400);
  await post("settings", "notice", { text: "Morning briefing" });
  await post("shifts", "holiday", { day: later, label: "Store closed" });
  const fields = {
    name: "Sample rider",
    phone: "9876543210",
    role: "Delivery rider",
    joined: day,
    basis: "Daily",
    rate: "600",
    overtime: "100",
    payout: "example@upi",
  };
  const credentials = await post("staff", "add", fields, 200);
  const [login, pin] = [...credentials.matchAll(/<code>(\w+)<\/code>/g)].map(
    (m) => m[1],
  );
  const p = await Employee.findOne({ login }).select("+payout +pin");
  assert.notEqual(p.pin, pin);
  assert.notEqual(p.payout, fields.payout);
  const employee = p.id;
  assert.equal(
    await visit("/manage/staff/" + employee + "/payout"),
    fields.payout,
  );
  const photo = new FormData();
  photo.set(
    "photo",
    new Blob(
      [
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      { type: "image/png" },
    ),
    "proof.png",
  );
  await visit("/manage/proof/" + employee + "/identity", photo);
  await visit("/manage/staff/" + employee + "/identity");
  await visit("/manage/staff/" + employee + "/photo", photo);
  await visit("/manage/staff/" + employee + "/photo");
  const staffPage = await visit("/manage/staff?id=" + employee);
  assert.match(staffPage, /employee-photo[^]*photo" alt=[^]*Full name[^]*access-light active/);
  assert.ok(!staffPage.includes(pin));
  await post("shifts", "roster", {
    day,
    employee,
    shift: "Morning",
    route: "Route A",
  });
  await post("shifts", "attendance", {
    day,
    employee,
    status: "Present",
    start: "05:00",
    end: "11:30",
    extra: "30",
  });
  assert.match(await visit("/manage/shifts?day=" + later), /Future date/);
  assert.match(await visit("/manage/payroll?month=" + later.slice(0,7)), /Payment opens/);
  const dailyLog = await visit("/manage/shifts?day=" + day);
  assert.match(dailyLog, /attendance-sheet[^]*workdays · 1<[^]*name="start" value="05:00"[^]*name="end" value="11:30"/);
  assert.doesNotMatch(dailyLog, />Work<|data-assigned/);
  assert.match(await visit("/manage/shifts?tab=2"), /leave-stack[^]*Leave requests[^]*Store holidays/);
  await post("payroll", "entry", {
    month,
    employee,
    kind: "Advance",
    amount: "50",
    note: "Cash",
  });
  await post("payroll", "entry", {
    month,
    employee,
    kind: "Bonus",
    amount: "5",
    note: "Festival",
  });
  for (const [name, tabs] of Object.entries(app.locals.manageSections)) {
    for (let i = 0; i < tabs.length - 2; i++)
      assert.match(
        await visit("/manage/" + name + "?tab=" + i),
        /class="workdesk"/,
      );
  }
  await post(
    "payroll",
    "pay",
    { employee, month, mode: "Cash", net: "100" },
    400,
  );
  await post("payroll", "pay", { employee, month, mode: "Cash", net: "60500" });
  await post(
    "payroll",
    "pay",
    { employee, month, mode: "Cash", net: "60500" },
    400,
  );
  await post("shifts", "attendance", { day, employee, status: "Absent" }, 400);
  assert.match(await visit("/manage/payroll?tab=2"), /605.00/);
  cookie = "";
  await visit("/team");
  await visit("/team/login", { login: fields.name, pin });
  assert.match(await visit("/team"), /Route A/);
  await visit("/team/logout", {});
  await visit("/team/login", { login, pin });
  const staff = cookie;
  assert.match(await visit("/team"), /Route A/);
  assert.match(await visit("/team"), /Morning briefing/);
  assert.match(await visit("/team"), /605.00/);
  await visit("/manage/staff", null, 403);
  await visit("/team/leave", { day: later, reason: "Travel" });
  cookie = manager;
  assert.match(await visit("/manage/shifts?tab=2&day=" + later), /Travel/);
  await post("shifts", "decision", {
    employee,
    day: later,
    decision: "Approved",
  });
  assert.equal(
    (await Ledger.findOne({ employee, month: later.slice(0, 7) })).days[0]
      .leave,
    "Approved",
  );
  await post("staff", "permissions", { role: fields.role, right0: "on" });
  cookie = staff;
  assert.doesNotMatch(await visit("/team"), /Morning briefing|605.00/);
  await visit("/team/leave", { day: later, reason: "Travel" }, 403);
  cookie = manager;
  await post("staff", "access", { employee });
  cookie = staff;
  assert.match(await visit("/team"), /Staff sign-in/);
  cookie = manager;
  assert.match(await visit("/manage/activity"), /payroll · pay/);
});
