# Gavlee engineering notes

## Request flow

```mermaid
flowchart LR
  Browser --> Web[Express and EJS]
  Web --> Session[Account and session checks]
  Session --> Checkout[Checkout and inventory]
  Checkout --> DB[(MongoDB)]
  Checkout --> Gateway[Razorpay]
  Gateway --> Webhook[Signed webhook]
  Webhook --> Capture[Conditional capture]
  Poller[Payment reconciliation] --> Gateway
  Poller --> Capture
  Capture --> DB
  Milk[Milk and cashback jobs] --> DB
  DB -. Optional change stream .-> Index[Local trie, heaps and page cache]
  Index --> Web
```

The application is a single deployable service. Transactions, unique indexes and conditional writes in MongoDB enforce correctness. Cache entries are advisory. With multiple web servers, enable `CATALOG_WATCH=on` on all servers with a replica set or sharded MongoDB. Each listener refreshes individual stock entries and rebuilds the index following catalog edits or reconnects. A full rebuild costs memory and time proportional to the catalog. Request limits remain per process.

## Purchase lifecycle

1. Validate the cart, load product prices in one query and check the request key. Reuse the identical body, account and key for a retry. A changed request returns 409.
2. Within a server, overlapping carts wait for earlier stock writes to finish. Once a cart reaches the front it rechecks availability. Independent carts can proceed concurrently. This local queue has no fixed capacity. Apply ingress limits before opening the service to high sustained traffic.
3. Replica sets and sharded deployments commit stock changes, first-expiring batch allocations and the order together. Out-of-stock aborts the transaction. Standalone MongoDB uses versioned updates and compensating releases. A process failure mid-cart on standalone can require manual review.
4. New online orders on transaction-capable databases reserve stock for at least 30 minutes. The expiry scan restores units exactly once if provider setup never started or a successful provider lookup reports no payments or only failed attempts. Authorizations, ambiguous setup and inconsistent responses retain their allocations. Missing lots or products block automatic restoration. A late capture becomes a staff review case and cannot trigger fulfillment. Released receipts are checked for another seven days and signed webhooks can still arrive later. Older orders and standalone MongoDB require manual inventory review.
5. Payment setup runs after the transaction. A definite rejection releases stock. An uncertain response retains the allocation and stops automatic retries of provider order creation. A verified capture can place a pending order once, via browser verification, webhook or polling.
6. When live credentials are present, a worker claims up to 20 eligible pending receipts per pass. It waits two minutes before the first check, five minutes between claims and six hours between unsuccessful checks for orders older than an hour. Each pass schedules the next one minute after completion. Set `PAYMENT_RECONCILIATION=off` to stop polling. The worker reads [Razorpay order payments](https://razorpay.com/docs/api/payments/fetch-payments-orders/). It never initiates a debit or refund.
7. The staff menu opens **Store operations**. The screen prioritizes late payments and shows up to 20 cases including pending checkouts older than 30 minutes. A signed capture can recover a missing ID by matching the authenticated [provider order](https://razorpay.com/docs/api/orders/fetch-with-id/) to the stored reference, notes, currency and total. When a provider ID is missing, look up the reference in the payment provider dashboard. Confirm the amount and final capture state before resolving the reservation. Elapsed time alone cannot establish payment failure.

Morning delivery and cashback use the existing MongoDB transaction workers. The account stores retry state, and a unique account/day index protects against duplicate deliveries. The morning scan only runs from 05:00 to 08:00 IST. A full-window outage requires operator follow-up.

## Stock planning

Managers can set a whole percentage from 0 through 50 when entering a batch. The default is zero. During the final 48 hours the server calculates the discount only on units actually allocated from the eligible lot. Cart lines consume shared lots in cart order. The final amount includes tax on the reduced price. Scheduled milk retains its independently agreed subscription rate.


The staff view estimates daily units from completed orders placed over the last 14 full IST days. It compares cumulative dated stock to estimated consumption before each deadline and reports the largest shortfall in demand. It excludes already expired inventory. Reorder recommendations target three days of cover after subtracting stock at risk. New products with no sales history have no reliable forecast. Quantities are suggestions only. Discarding an expired batch updates the lifetime discarded count for that product in the same database write.

## Verification and measurements

Run `npm ci` and `npm run lint`. For full integration coverage, use a disposable local MongoDB replica set with a writable primary. Substitute its port for 27017.

```sh
GAVLEE_TEST_PORT=27017 MILK_TEST_PORT=27017 node --experimental-test-coverage --test
GAVLEE_TEST_PORT=27017 CHECKOUT_CONCURRENCY=1000 npm run benchmark
GAVLEE_TEST_PORT=27017 npm run verify:cluster
GAVLEE_TEST_PORT=27017 npm run benchmark:milk
npm run verify:outage
```

The benchmark creates a random local database, inserts 100,000 synthetic listings, warms the catalog, sends 2,000 prefix searches and 1,000 product detail requests at concurrency 50 and makes 1,000 independent pickup attempts on one ten-unit product. It cleans up its own database on normal completion. The default checkout concurrency is 100. At 1,000 the client establishes all TCP connections before starting the timer. An earlier cold burst encountered connection resets on the local machine. This is an application contention test, not a cold connection capacity or sustained sales test.

Local sample on macOS arm64, 10 logical CPUs, 16 GiB RAM, Node 26.13.0 and a single MongoDB replica member, with server and client on the same machine:

| Operation | p50 | p95 | p99 | Result |
|---|---:|---:|---:|---|
| Prefix search | 3.80 ms | 6.44 ms | 39.10 ms | 2,000 successful responses |
| Product API by ID | 7.52 ms | 10.89 ms | 15.04 ms | 1,000 successful responses |
| Checkout with 1,000 open connections | 329.70 ms | 391.65 ms | 396.73 ms | 10 placed, 990 conflicts, 0 remaining units |

The same checkout workload measured 4,176.54 ms p95 before serializing overlapping carts locally. Each figure comes from one run. The workload is dominated by stock rejections. It does not measure successful payment throughput, full catalog page rendering, internet latency or fault tolerance of a multi-node database.

## Failure drills

- Two independent web processes received five identical checkout requests and 99 independent attempts against ten units. The five requests returned one reference. Ten sales and 90 conflicts resulted. Both catalog watchers observed an external restock.
- The milk benchmark exits the first worker after one committed delivery, starts another worker on the same business day and runs a third retry. With 10,000 synthetic accounts and 10,000 litres, 10,000 orders and 10,000 debits completed in 69.94 seconds with no stock remaining. This tests the delivery worker and the database, excluding external notifications.
- The outage test requires a local mongod executable. It owns and removes a temporary database. The stock endpoint returned four units before shutdown, HTTP 503 during the outage and nine after restart and refresh. The server shares a single refresh among requests after reconnection.
- The catalog uses 48-item cursor pages and stock polling only requests visible IDs. The search index still holds all titles in memory.
- Import [the Grafana dashboard](grafana.json) and select a Prometheus data source that scrapes Gavlee. The panel definitions have been checked locally. Production scraping and notifications need a running monitoring service.

## Container and operations

Build with `docker build -t gavlee .`. Supply secrets only at runtime. For production, use `docker run --rm --env-file .env -p 127.0.0.1:8080:8080 gavlee` behind an HTTPS proxy, with a MongoDB URI reachable from the container. The container sets production mode, so session cookies require HTTPS. Railway still uses the existing Railpack configuration.

- Set `AUTH_MODE=live` and all SMTP settings before accepting real accounts. A missing mode retains password-free preview access. Use separate databases. Never put customer data in the preview.
- Live password reset accepts a one-time emailed code for ten minutes. Reset revokes the active session. The reset form uses the same response for registered and unknown addresses. The sign-in verification screen offers a replacement code after one minute.
- `/ready` allows read-only preview fallback. `/health` requires a database connection. Production access logs include the method, status and latency.
- Set an unpredictable `METRICS_TOKEN` of at least 32 characters to enable `GET /metrics`. Send it as a bearer token over HTTPS on a private monitoring network. Scrape every instance. The Prometheus histogram tracks four fixed request groups. Alert on sustained 5xx responses and inspect checkout conflict counts separately.

Example PromQL for five-minute p95 by request group:

```promql
histogram_quantile(0.95, sum by (le, group) (rate(gavlee_http_duration_seconds_bucket[5m])))
```
