const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const ejs = require("ejs");

test("cart adjusts short stock and resumes the same pickup after a lost response", async () => {
  const html = await ejs.renderFile(require.resolve("../views/listings/cart.ejs"), {
    layout() {}, member: { _id: "sample", name: "Test", addresses: [{ area: "Pune" }] },
    demo: true, cartOnline: true, preview: false, deliveryFee: 80, gstPercent: 5,
  });
  const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  const element = () => ({
    handlers: {}, children: [], setAttribute() {}, querySelectorAll: () => [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren() { this.children = []; },
    addEventListener(key, handler) { this.handlers[key] = handler; },
  });
  const nodes = {};
  const get = id => nodes[id] ||= element();
  const form = get("checkoutForm");
  form.elements = { fulfillment: {}, destination: { value: "home" } };
  get("cashMethod").checked = true;
  const storage = new Map([["cart", JSON.stringify([{ id: "a", title: "Milk", price: 40, quantity: 2 }])]]);
  const store = { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) };
  const requests = [];
  vm.runInNewContext(script, {
    document: {
      body: { dataset: { cartKey: "cart" } }, getElementById: get, createElement: element,
      querySelector: () => null, querySelectorAll: selector => selector.includes("paymentMethod") ? [get("cashMethod")] : [],
    },
    window: element(), localStorage: store, sessionStorage: store,
    crypto: require("node:crypto").webcrypto, TextEncoder,
    async fetch(url, options) {
      if (url === "/cart/pickup-availability") {
        return Response.json([{ id: "a", available: requests.length ? 0 : 1, price: 40, pickup: true }]);
      }
      requests.push(options.headers["Idempotency-Key"]);
      if (requests.length === 1) throw new Error("Connection lost");
      return Response.json({ reference: "ABC", total: 42, fulfillment: "pickup" });
    },
  });
  await new Promise(setImmediate);
  assert.equal(get("placeOrder").disabled, true);
  get("cartItems").children[1].children[1].children[1].children[0].onclick();
  assert.equal(get("cartTotal").textContent, "122");
  get("storePickup").checked = true;
  form.handlers.change();
  assert.equal(get("cartTotal").textContent, "42");
  const submit = () => form.handlers.submit({ preventDefault() {} });
  await submit();
  assert.equal(requests.length, 1);
  const ready = Promise.withResolvers();
  Object.defineProperty(get("placeOrder"), "disabled", {
    get() { return this.blocked; },
    set(value) { this.blocked = value; if (!value) ready.resolve(); },
  });
  await get("retryCatalog").handlers.click();
  await ready.promise;
  assert.equal(get("placeOrder").textContent, "Retry checkout");
  await submit();
  assert.equal(requests[0], requests[1]);
  assert.equal(get("orderReference").textContent, "ABC");
  assert.equal(storage.has("cart"), false);
  assert.doesNotMatch(get("referenceNote").textContent, /Scan/);
});
