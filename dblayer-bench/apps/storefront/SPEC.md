# Storefront: database layer spec

You are building the persistence layer of a small online store. The HTTP layer is out of scope:
implement the repository module `src/repo.mjs`, which the rest of the app (and `tests/`) calls.

## Contract

`src/repo.mjs` must export `async function createRepo(conn)`, where `conn` is the object returned by
`connect()` in `src/db.mjs`. It returns an object with the async methods below.

- IDs are **strings** (any format you choose). Timestamps are JS `Date` objects.
- Money is integer cents. Returned objects are plain objects with exactly the documented fields
  (extra fields are allowed; missing fields are not).
- Errors: throw an `Error` whose `code` property is one of
  `NOT_FOUND`, `DUPLICATE`, `OUT_OF_STOCK`, `INVALID_TRANSITION`, `NOT_PURCHASED`, `VALIDATION`.
- Data must be persisted in the database (a fresh connection must see it).
- The store is used concurrently; operations that touch several records must be atomic.

## Methods

| Method | Behaviour |
|---|---|
| `init()` | Create whatever schema, constraints and indexes the app needs. Idempotent: calling it twice is fine. Called once on an empty database. |
| `createCustomer({ email, name })` | Returns `{ id, email, name, createdAt }`. Email is unique, compared case-insensitively → `DUPLICATE`. Stored/returned lower-cased. |
| `getCustomer(id)` | Customer or `null`. |
| `createProduct({ sku, name, priceCents, stock, tags })` | Returns `{ id, sku, name, priceCents, stock, tags }`. `sku` unique → `DUPLICATE`. `priceCents` ≥ 0 integer, `stock` ≥ 0 integer, else `VALIDATION`. `tags` is an array of strings (default `[]`). |
| `getProduct(id)` | Product or `null`. |
| `listProducts({ tag, minPriceCents, maxPriceCents, limit = 20, offset = 0 })` | Products matching all given filters (each optional; `tag` = product has that tag; price bounds inclusive), sorted by `name` ascending, then `id`. Returns `{ items, total }` where `total` is the count before paging. |
| `placeOrder({ customerId, items: [{ productId, qty }], shippingAddress })` | Creates an order with `status: "placed"`. Each line snapshots the product's current `name` and `priceCents`. Decrements stock for every line atomically: if any line lacks stock → `OUT_OF_STOCK` and **nothing** changes. Unknown customer/product → `NOT_FOUND`. Empty items or `qty < 1` → `VALIDATION`. `shippingAddress` is `{ line1, city, postalCode, country }`. Returns the full order (see `getOrder`). |
| `getOrder(id)` | `{ id, customerId, status, shippingAddress, items: [{ productId, name, priceCents, qty }], totalCents, createdAt }` or `null`. Items in the order they were placed. |
| `listOrdersForCustomer(customerId, { limit = 20 } = {})` | That customer's orders (full shape), newest first. |
| `updateOrderStatus(orderId, status)` | Allowed transitions: `placed→paid`, `paid→shipped`, `shipped→delivered`, `placed→cancelled`, `paid→cancelled`. Anything else → `INVALID_TRANSITION`; unknown order → `NOT_FOUND`. Cancelling restores the stock of every line, atomically with the status change. Returns the updated order. |
| `addReview({ productId, customerId, rating, body })` | `rating` integer 1–5 else `VALIDATION`. The customer must have a non-cancelled order containing the product → else `NOT_PURCHASED`. One review per customer per product → `DUPLICATE`. Returns `{ id, productId, customerId, rating, body, createdAt }`. |
| `getProductWithReviews(productId)` | `{ product, reviewCount, avgRating, latestReviews }` — `avgRating` is a number rounded to 2 decimals (`null` if no reviews), `latestReviews` is the 5 newest reviews, newest first. `null` if the product does not exist. |
| `topProductsByRevenue({ since, limit = 5 })` | Over orders created at or after `since` whose status is not `cancelled`: `[{ productId, name, unitsSold, revenueCents }]` sorted by `revenueCents` desc, then `productId`. Revenue uses the snapshotted line price. `name` is the product's current name. |
