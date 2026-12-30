// PROTECTED acceptance suite (identical for every database lane). Do not modify.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connect, resetDatabase } from "../src/db.mjs";
import { createRepo } from "../src/repo.mjs";

let conn;
let repo;

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, `expected error code ${code}, got ${err.code} (${err.message})`);
    return true;
  });
}

const addr = { line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" };

before(async () => {
  await resetDatabase();
  conn = await connect();
  repo = await createRepo(conn);
  await repo.init();
  await repo.init(); // idempotent
});

after(async () => {
  await conn?.close();
});

test("customers: create, get, unique case-insensitive email", async () => {
  const c = await repo.createCustomer({ email: "Ada@Example.com", name: "Ada" });
  assert.equal(typeof c.id, "string");
  assert.equal(c.email, "ada@example.com");
  assert.ok(c.createdAt instanceof Date);
  const got = await repo.getCustomer(c.id);
  assert.equal(got.name, "Ada");
  await rejectsWith(repo.createCustomer({ email: "ADA@example.com", name: "Other" }), "DUPLICATE");
  assert.equal(await repo.getCustomer(missingId(c.id)), null);
});

test("products: create, validate, unique sku, list with filters and paging", async () => {
  const p = await repo.createProduct({ sku: "MUG-1", name: "Mug", priceCents: 1200, stock: 5, tags: ["kitchen"] });
  assert.equal(typeof p.id, "string");
  assert.deepEqual(p.tags, ["kitchen"]);
  await rejectsWith(repo.createProduct({ sku: "MUG-1", name: "Mug 2", priceCents: 1, stock: 1, tags: [] }), "DUPLICATE");
  await rejectsWith(repo.createProduct({ sku: "BAD-1", name: "Bad", priceCents: -1, stock: 1, tags: [] }), "VALIDATION");
  await rejectsWith(repo.createProduct({ sku: "BAD-2", name: "Bad", priceCents: 10, stock: 1.5, tags: [] }), "VALIDATION");
  await repo.createProduct({ sku: "BOWL-1", name: "Bowl", priceCents: 800, stock: 5, tags: ["kitchen", "sale"] });
  await repo.createProduct({ sku: "TEE-1", name: "T-Shirt", priceCents: 2000, stock: 5, tags: ["apparel"] });
  await repo.createProduct({ sku: "APRON-1", name: "Apron", priceCents: 1500, stock: 0 });

  const kitchen = await repo.listProducts({ tag: "kitchen" });
  assert.equal(kitchen.total, 2);
  assert.deepEqual(kitchen.items.map((x) => x.name), ["Bowl", "Mug"]);

  const priced = await repo.listProducts({ minPriceCents: 1200, maxPriceCents: 2000 });
  assert.deepEqual(priced.items.map((x) => x.name), ["Apron", "Mug", "T-Shirt"]);

  const page = await repo.listProducts({ limit: 2, offset: 1 });
  assert.equal(page.total, 4);
  assert.deepEqual(page.items.map((x) => x.name), ["Bowl", "Mug"]);
  const [apron] = (await repo.listProducts({ limit: 1 })).items;
  assert.deepEqual(apron.tags, []);
});

test("orders: place, snapshot prices, totals, stock decrement", async () => {
  const c = await repo.createCustomer({ email: "bob@example.com", name: "Bob" });
  const a = await repo.createProduct({ sku: "A-1", name: "Alpha", priceCents: 1000, stock: 10, tags: [] });
  const b = await repo.createProduct({ sku: "B-1", name: "Beta", priceCents: 250, stock: 3, tags: [] });
  const order = await repo.placeOrder({
    customerId: c.id,
    items: [{ productId: a.id, qty: 2 }, { productId: b.id, qty: 3 }],
    shippingAddress: addr,
  });
  assert.equal(order.status, "placed");
  assert.equal(order.totalCents, 2750);
  assert.deepEqual(
    order.items.map(({ productId, name, priceCents, qty }) => ({ productId, name, priceCents, qty })),
    [
      { productId: a.id, name: "Alpha", priceCents: 1000, qty: 2 },
      { productId: b.id, name: "Beta", priceCents: 250, qty: 3 },
    ],
  );
  assert.deepEqual(order.shippingAddress, addr);
  assert.ok(order.createdAt instanceof Date);
  assert.equal((await repo.getProduct(a.id)).stock, 8);
  assert.equal((await repo.getProduct(b.id)).stock, 0);
  const again = await repo.getOrder(order.id);
  assert.equal(again.totalCents, 2750);
  assert.equal(again.items.length, 2);
  assert.equal(again.items[0].name, "Alpha");
});

test("orders: out of stock is all-or-nothing; validation; not found", async () => {
  const c = await repo.createCustomer({ email: "cy@example.com", name: "Cy" });
  const a = await repo.createProduct({ sku: "C-1", name: "Gamma", priceCents: 100, stock: 5, tags: [] });
  const b = await repo.createProduct({ sku: "C-2", name: "Delta", priceCents: 100, stock: 1, tags: [] });
  await rejectsWith(
    repo.placeOrder({ customerId: c.id, items: [{ productId: a.id, qty: 2 }, { productId: b.id, qty: 2 }], shippingAddress: addr }),
    "OUT_OF_STOCK",
  );
  assert.equal((await repo.getProduct(a.id)).stock, 5);
  assert.equal((await repo.getProduct(b.id)).stock, 1);
  assert.equal((await repo.listOrdersForCustomer(c.id)).length, 0);
  await rejectsWith(repo.placeOrder({ customerId: c.id, items: [], shippingAddress: addr }), "VALIDATION");
  await rejectsWith(repo.placeOrder({ customerId: c.id, items: [{ productId: a.id, qty: 0 }], shippingAddress: addr }), "VALIDATION");
  await rejectsWith(repo.placeOrder({ customerId: missingId(c.id), items: [{ productId: a.id, qty: 1 }], shippingAddress: addr }), "NOT_FOUND");
  await rejectsWith(repo.placeOrder({ customerId: c.id, items: [{ productId: missingId(a.id), qty: 1 }], shippingAddress: addr }), "NOT_FOUND");
});

test("orders: concurrent orders never oversell", async () => {
  const p = await repo.createProduct({ sku: "HOT-1", name: "Hot Item", priceCents: 500, stock: 3, tags: [] });
  const customers = [];
  for (let i = 0; i < 8; i++) customers.push(await repo.createCustomer({ email: `buyer${i}@example.com`, name: `Buyer ${i}` }));
  const results = await Promise.allSettled(
    customers.map((c) => repo.placeOrder({ customerId: c.id, items: [{ productId: p.id, qty: 1 }], shippingAddress: addr })),
  );
  const ok = results.filter((r) => r.status === "fulfilled").length;
  const oos = results.filter((r) => r.status === "rejected" && r.reason.code === "OUT_OF_STOCK").length;
  assert.equal(ok, 3, `exactly 3 orders should succeed, got ${ok}`);
  assert.equal(oos, 5, `the other 5 must fail with OUT_OF_STOCK, got ${oos}`);
  assert.equal((await repo.getProduct(p.id)).stock, 0);
});

test("orders: list newest first; status transitions; cancel restores stock", async () => {
  const c = await repo.createCustomer({ email: "dee@example.com", name: "Dee" });
  const p = await repo.createProduct({ sku: "D-1", name: "Epsilon", priceCents: 300, stock: 10, tags: [] });
  const o1 = await repo.placeOrder({ customerId: c.id, items: [{ productId: p.id, qty: 1 }], shippingAddress: addr });
  await sleep(5);
  const o2 = await repo.placeOrder({ customerId: c.id, items: [{ productId: p.id, qty: 4 }], shippingAddress: addr });
  const list = await repo.listOrdersForCustomer(c.id);
  assert.deepEqual(list.map((o) => o.id), [o2.id, o1.id]);
  assert.equal(list[0].items[0].qty, 4);
  assert.equal((await repo.listOrdersForCustomer(c.id, { limit: 1 })).length, 1);

  assert.equal((await repo.updateOrderStatus(o1.id, "paid")).status, "paid");
  assert.equal((await repo.updateOrderStatus(o1.id, "shipped")).status, "shipped");
  await rejectsWith(repo.updateOrderStatus(o1.id, "cancelled"), "INVALID_TRANSITION");
  await rejectsWith(repo.updateOrderStatus(o1.id, "placed"), "INVALID_TRANSITION");
  assert.equal((await repo.updateOrderStatus(o1.id, "delivered")).status, "delivered");
  await rejectsWith(repo.updateOrderStatus(missingId(o1.id), "paid"), "NOT_FOUND");

  assert.equal((await repo.getProduct(p.id)).stock, 5);
  const cancelled = await repo.updateOrderStatus(o2.id, "cancelled");
  assert.equal(cancelled.status, "cancelled");
  assert.equal((await repo.getProduct(p.id)).stock, 9);
  await rejectsWith(repo.updateOrderStatus(o2.id, "paid"), "INVALID_TRANSITION");
});

test("reviews: purchase required, one per customer, aggregates", async () => {
  const p = await repo.createProduct({ sku: "R-1", name: "Reviewed", priceCents: 1000, stock: 100, tags: [] });
  const buyers = [];
  for (let i = 0; i < 7; i++) {
    const c = await repo.createCustomer({ email: `rev${i}@example.com`, name: `Rev ${i}` });
    await repo.placeOrder({ customerId: c.id, items: [{ productId: p.id, qty: 1 }], shippingAddress: addr });
    buyers.push(c);
  }
  const stranger = await repo.createCustomer({ email: "stranger@example.com", name: "Stranger" });
  await rejectsWith(repo.addReview({ productId: p.id, customerId: stranger.id, rating: 5, body: "?" }), "NOT_PURCHASED");

  const canceller = await repo.createCustomer({ email: "cancel@example.com", name: "Canceller" });
  const co = await repo.placeOrder({ customerId: canceller.id, items: [{ productId: p.id, qty: 1 }], shippingAddress: addr });
  await repo.updateOrderStatus(co.id, "cancelled");
  await rejectsWith(repo.addReview({ productId: p.id, customerId: canceller.id, rating: 5, body: "?" }), "NOT_PURCHASED");

  await rejectsWith(repo.addReview({ productId: p.id, customerId: buyers[0].id, rating: 6, body: "x" }), "VALIDATION");
  const ratings = [5, 4, 4, 3, 5, 2, 4];
  const reviews = [];
  for (let i = 0; i < 7; i++) {
    reviews.push(await repo.addReview({ productId: p.id, customerId: buyers[i].id, rating: ratings[i], body: `review ${i}` }));
    await sleep(3);
  }
  assert.equal(typeof reviews[0].id, "string");
  assert.ok(reviews[0].createdAt instanceof Date);
  await rejectsWith(repo.addReview({ productId: p.id, customerId: buyers[0].id, rating: 1, body: "again" }), "DUPLICATE");

  const view = await repo.getProductWithReviews(p.id);
  assert.equal(view.product.id, p.id);
  assert.equal(view.reviewCount, 7);
  assert.equal(view.avgRating, 3.86);
  assert.deepEqual(view.latestReviews.map((r) => r.body), ["review 6", "review 5", "review 4", "review 3", "review 2"]);

  const empty = await repo.createProduct({ sku: "R-2", name: "Unreviewed", priceCents: 1, stock: 1, tags: [] });
  const ev = await repo.getProductWithReviews(empty.id);
  assert.equal(ev.reviewCount, 0);
  assert.equal(ev.avgRating, null);
  assert.deepEqual(ev.latestReviews, []);
  assert.equal(await repo.getProductWithReviews(missingId(p.id)), null);
});

test("report: top products by revenue since a date, excluding cancelled", async () => {
  const since = new Date();
  await sleep(5);
  const c = await repo.createCustomer({ email: "rep@example.com", name: "Reporter" });
  const x = await repo.createProduct({ sku: "X-1", name: "Xray", priceCents: 1000, stock: 100, tags: [] });
  const y = await repo.createProduct({ sku: "Y-1", name: "Yankee", priceCents: 300, stock: 100, tags: [] });
  const z = await repo.createProduct({ sku: "Z-1", name: "Zulu", priceCents: 5000, stock: 100, tags: [] });
  await repo.placeOrder({ customerId: c.id, items: [{ productId: x.id, qty: 2 }, { productId: y.id, qty: 10 }], shippingAddress: addr });
  await repo.placeOrder({ customerId: c.id, items: [{ productId: y.id, qty: 5 }], shippingAddress: addr });
  const cancelled = await repo.placeOrder({ customerId: c.id, items: [{ productId: z.id, qty: 3 }], shippingAddress: addr });
  await repo.updateOrderStatus(cancelled.id, "cancelled");

  const top = await repo.topProductsByRevenue({ since, limit: 5 });
  assert.deepEqual(
    top.map((r) => [r.name, r.unitsSold, r.revenueCents]),
    [["Yankee", 15, 4500], ["Xray", 2, 2000]],
  );
  assert.equal(top[0].productId, y.id);
  const top1 = await repo.topProductsByRevenue({ since, limit: 1 });
  assert.equal(top1.length, 1);
});

test("persistence: a fresh connection sees committed data", async () => {
  const c = await repo.createCustomer({ email: "persist@example.com", name: "Persist" });
  const p = await repo.createProduct({ sku: "P-1", name: "Persisted", priceCents: 700, stock: 2, tags: ["t"] });
  const o = await repo.placeOrder({ customerId: c.id, items: [{ productId: p.id, qty: 1 }], shippingAddress: addr });
  const conn2 = await connect();
  try {
    const repo2 = await createRepo(conn2);
    const again = await repo2.getOrder(o.id);
    assert.equal(again.totalCents, 700);
    assert.equal((await repo2.getProduct(p.id)).stock, 1);
    assert.equal((await repo2.getCustomer(c.id)).email, "persist@example.com");
  } finally {
    await conn2.close();
  }
});

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// An id of the same format that certainly does not exist.
function missingId(id) {
  if (/^[0-9a-f]{24}$/i.test(id)) return "0".repeat(24);
  if (/^\d+$/.test(id)) return "999999999";
  if (/^[0-9a-f-]{36}$/i.test(id)) return "00000000-0000-4000-8000-000000000000";
  return `${id}-missing`;
}
