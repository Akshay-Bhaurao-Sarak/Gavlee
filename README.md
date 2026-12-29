# Gavlee
![Logo for brand](public/readmemd.png)

Gavlee is a dairy-commerce application for browsing products, managing inventory, and placing delivery or pickup orders. The production site is [gavlee-production.up.railway.app](https://gavlee-production.up.railway.app).

[Architecture, operational guidance and load test results](docs/engineering.md) · [Core HTTP API](docs/openapi.json)

## Recruiter demo

Run `npm start` or `npm run dev` with MongoDB available. Demo mode is the default for all startup methods, including `nodemon app.js`, `node app.js` and hosted imports. Choose Customer or Store Manager in the top-right corner, then press Click to Start to play the introduction. When the video ends, click Sign In on the selected profile’s page. Both demo roles land on Home, where the profile toggle sits inside the navbar to the left of the separate profile menu. Visitors can still browse as guests. Switching roles preserves the customer profile until logout. The disabled email and password fields illustrate the design. Log In submits only the selected role. Customer signup accepts a sample name and service address. Demo mode never checks a password or code. The earlier browser simulation is preserved in [the inactive example](demo-auth-example.md). Live authentication remains in `routes/account.js` behind `AUTH_MODE=live`.

Quick customer access starts with PCMC, Pune. Signup sets the service address as the checkout default. Choose Use another address for a single delivery without changing the default.

When the demo database cannot connect, a read-only preview supports role selection, login, the dashboard and catalog browsing. Preview cookies are ignored by database-backed routes. Saving and checkout require MongoDB. The /health endpoint reports database health while /ready allows the read-only demo to start.

The shared `gavlee_demo` database starts with sample products. All demo managers can change the demo catalog and view demo orders, so use fictional details only. Demo mode skips Atlas catalog sync, scheduled milk jobs and real payments. The database user needs access to `gavlee_demo`. The database shell and manual seed tools still target the live database.

For real accounts set `AUTH_MODE=live` in the environment, configure SMTP and restart. Live mode uses `gavlee` and requires verified credentials. Never import customer data into the demo database.

## Architecture

- **Web:** Express 5 serves EJS pages and static assets. `app.js` exposes the app and starts the HTTP server only when run directly.
- **Data:** Mongoose models store accounts, listings, orders, stock batches, and subscription state in MongoDB.
- **Catalog and inventory:** `utils/catalog.js` maintains an in-memory prefix Trie, bounded page cache, and stock-alert indexes. `utils/inventory.js` reserves stock and allocates earliest-expiring batches first.
- **Background work:** `jobs/milk.js` runs scheduled subscription deliveries and monthly wallet cashback; these transactional jobs require a MongoDB replica set or sharded cluster.
- **Payments:** Razorpay orders are created by the checkout flow. Signed webhooks and checkout verification confirm captures.

## API overview

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Railway health check; reports database connectivity. |
| `GET /api/products/suggest?q=...` | Search the in-memory product Trie. |
| `GET /api/products/stock` | Read current indexed stock levels. |
| `POST /locations`, `POST /cart/address` | Resolve and validate delivery locations. |
| `POST /orders` | Create an idempotent delivery or pickup checkout. |
| `POST /orders/razorpay/verify` | Verify a captured payment with Razorpay. |
| `POST /api/webhooks/razorpay` | Validate Razorpay payment-captured webhooks. `/webhooks/razorpay` remains an alias. |
| `/listings/*`, `/account/*` | Product and customer account pages and actions. |

## Concurrency and payment security

Checkout aggregates duplicate cart lines and uses a conditional MongoDB update that requires sufficient stock and the expected listing version. A reservation marker prevents duplicate deductions; failed multi-item reservations restore earlier stock changes. The integration test races 20 buyers for one unit and verifies exactly one checkout succeeds while 19 receive HTTP 409. Milk subscription debits and stock changes use MongoDB transactions.

The product Trie returns up to five prefix matches in O(L) time for a query of length L. Min-heaps support earliest-expiry stock allocation and expiring/low-stock alerts.

The Razorpay webhook verifies HMAC-SHA256 over the original request bytes before JSON parsing, then validates the capture and event ID before updating an order. Checkout verification also checks the provider's captured payment details against the saved order.

## Local setup

Requires Node.js 22.13+ (22.x) or 24+ and MongoDB. Install dependencies, set `MONGODB_URI` if MongoDB is not available at the local default, then start the app:

```sh
npm ci
npm start
```

Run `npm test` to execute the Node.js suite. The account and payment integration tests connect to MongoDB at `127.0.0.1:27017` by default; `GAVLEE_TEST_PORT` selects another port. The milk transaction integration test also runs when `MILK_TEST_PORT` is set and requires a replica set. GitHub Actions provisions a temporary replica set and runs the tests on pushes to `main` and pull requests targeting `main`. Railway production tracks `main` with **Wait for CI** enabled.

For development, use `npm run dev`. `npm run db:shell` opens MongoShell against the live `gavlee` database.

### Local MongoDB changes and Atlas

With the Gavlee Atlas URI configured, the app writes its product and order changes directly to Atlas. While the local app is running, it also checks the local `gavlee` database about every 30 seconds for changes made outside the app. This covers document inserts, edits and deletes. The first pass copies missing documents and records matching documents. Existing Atlas documents that differ are left in place and reported as conflicts. The sync is one-way and skips database and collection drops.

The local checkpoint is ignored by Git. Keep it in place so the next run can distinguish edits from the initial copy. Start the app with `npm run dev` or run a single pass with `node --env-file=.env init/sync-listings-to-atlas.js`. Other local databases and the backup folder are outside the sync.

## Deploying to Railway

Create a Railway service from this repository. In the service's **Variables** tab, add `MONGODB_URI` with the complete Atlas connection string from the private `.env` file, then review and deploy the staged variable change. If the service already has `MONGODB_PASSWORD`, the app uses it with the Gavlee Atlas database user and cluster. Railway uses `npm start`, listens on its injected `PORT`, and checks `/ready` before promoting the deployment.

## Customer accounts and store staff

Use the round avatar beside the cart to create an account or log in. Each account has one active session lasting seven days. Production cookies require HTTPS. Guests can check out without registering. Track Delivery appears only for signed-in customers with active delivery items. Pickup-only orders stay in My Orders. Only orders placed while signed in appear in My Orders. Reorder adds current catalog items to the cart for review.

New accounts are customers. To enable the Store Dashboard, a database administrator can assign the role `staff` or `admin` to a trusted account in the `accounts` collection after independently checking its identity. The dashboard covers active order status updates, morning milk schedules and support reports. Product creation, editing, deletion and inventory updates require staff or admin access.

### SMTP email verification in live mode

Set `SMTP_HOST`, `SMTP_PORT` (587 for STARTTLS or 465 for implicit TLS), `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` in the local .env file and in the deployment environment. Use your provider's SMTP credentials and an authorized sender. Keep secrets out of Git. Restart the server after changes. Registration and login require working SMTP.

After entering credentials, enter the emailed six-digit code in the same browser within ten minutes. Each code allows five guesses. Use Resend code after one minute to request a replacement. The previous code then expires. Signup creates the customer account only after verification. Customers land on My Orders and staff and admins land on Home. The protected staff dashboard remains available at `/account/staff`.

## Morning milk subscriptions

Run the web service continuously with Node 22.13+ (22.x) or 24+ and a MongoDB replica set or sharded cluster. The scheduler starts with the application. Standalone MongoDB keeps manual schedules available and disables automated billing. Set `MILK_SCHEDULER=off` to disable it on a particular service, including development instances sharing a production database.

The startup log reports the MongoDB setting source and whether transactions are supported, without logging the connection string. `MONGODB_URI` takes precedence over `MONGODB_PASSWORD`. The `/ready` response includes `transactionSupport`, `milkSchedulerEnabled` and `milkSchedulerDisabledReason` for deployment checks.

Existing plans remain manual. Customers opt in under Milk Subscriptions and authorize a maximum price per litre for the selected `COW MILK` listing. One inventory unit equals one litre. Automatic subscriptions receive 3.5% off the regular catalog price per litre, rounded to the nearest paise. Delivery is included and the plan adds no other fees. Quantities range from 0.5 to 20 litres. A price increase above the approved rate requires a fresh approval. Set stock in the correct environment and fund the prepaid balance through your existing administrative process. The app has no wallet top-up integration. Payment reminders cannot be charged.

Customers who select **Monthly wallet** also earn 5% cashback on successful subscription debits after the 3.5% discount. The plan renews by calendar month and supports both daily and alternate-day deliveries. Standard plans, manual schedules and individual purchases earn no cashback. Pausing or cancelling preserves cashback already earned.

At midnight IST on the first day of the next month, the scheduler totals eligible paise per account and rounds the 5% credit once. An hourly scan and startup scan catch up missed months. The wallet credit, unique monthly receipt and settlement of the paid orders commit together. The wallet shows the latest 12 monthly credits.

The [node-cron scheduler](https://nodecron.com/scheduling-options.html) scans every five minutes from 05:00 through 07:55 Asia/Kolkata and once at startup during that window. Daily and alternate-day plans use the start date as their anchor. Vacation mode and individual skipped dates leave the cadence unchanged. The worker reads the home address and ignores one-time drops.

A [MongoDB transaction](https://mongoosejs.com/docs/transactions.html) commits the wallet debit in paise, milk stock deduction, run state and delivery order together. A unique account and delivery-date index protects against duplicate workers. Staff dispatch automatic subscriptions from active orders only. The wallet lists the last ten debits.

Insufficient funds, unavailable stock and invalid delivery details retry after 15, 30 and 60 minutes, with no retries at or after 08:00. The account stores the latest outcome and next eligible attempt in `milkRun`. Uncommitted database failures remain eligible on the next scan. A missed morning is never billed retroactively.

Set `MILK_TEST_PORT` to a local test replica set port and run `node --test test/milk.test.js` for transaction, concurrency and retry coverage. Without this variable only the calendar test runs in that file.

Run `node --test test/account.test.js` with a local MongoDB instance listening on port 27017. Set `GAVLEE_TEST_PORT` to choose a different local port. The test creates and removes a separate, randomly named database.

## Delivery locations

Signup requires a home address. Login requires email, password and an emailed code. A saved address appears as text at checkout. Maps open after a location search or suggestion selection. Use the navbar location button to change home or select a drop point for the next delivery. Checkout lets the customer switch between them. Store pickup needs no address and leaves the temporary address intact.

Google Maps shows the selected coordinates in hybrid view with satellite imagery, road names and points of interest. Google Places supplies India-based suggestions after three characters. Selecting a suggestion positions the pin. Without a browser key, the embedded Google preview shows the pin and Adjust pin opens a Leaflet and OpenStreetMap picker. Choosing a point returns to Google satellite view.

For dragging directly on satellite imagery, enable the Google Maps JavaScript API and Places API (New) and set GOOGLE_MAPS_BROWSER_KEY in the server environment. Restrict this browser-visible key to those APIs and the site's HTTP referrers. Set GOOGLE_MAPS_MAP_ID to your JavaScript map ID in production. The development default is DEMO_MAP_ID. Restart the app after setting these values. Keep credentials out of tracked files.

Gavlee sends locality searches and selected map coordinates to Photon for geocoding. Enter private building details in the separate street field. The server accepts locations resolved to India, and asks customers to retry ambiguous or unavailable searches. This is country-level validation, not proof of doorstep serviceability. Map search and tiles need an internet connection. For higher traffic, configure PHOTON_URL with a dedicated Photon server.

## Catalog search and caching

On All Products, type a product name or word prefix into the search bar below the carousel. Arrow keys move through results, Enter opens a product and Escape closes the suggestions. The server builds a trie at startup from listing titles and caches up to five distinct matches per prefix in catalog ID order. The seed title PANNER also matches paneer. The public `GET /api/products/suggest?q=pan` route runs before session lookup and reads only the trie. Prefix lookup takes O(L) time for L input characters. Network latency is separate.

The catalog and product detail routes share a 100-entry Map LRU with a 60-second TTL. Only product data is cached. Account details and rendered HTML remain request-specific. In-app product creation, edits and deletion rebuild the search index and clear cached data. Inventory writes invalidate the affected listing and catalog. Checkout always reads fresh data. These indexes are process-local. Restart other instances after out-of-band catalog changes to refresh their search and alert indexes.

## Inventory

Staff can use Edit Product to **Date existing stock** without increasing the total, or **Add new stock** with a batch code, units and use-by date. The date is inclusive in India. Free-text shelf life does not supply a batch date. The total counts physical stock, including expired batches until staff discard them. Undated units are available after all usable dated units.

Checkout and milk subscriptions use a min-heap over the current product batches to allocate earliest expiry first. Each order records its dated allocations for staff picking. Guarded writes reject concurrent batch changes and checkout rollback restores the original lots. Staff see expiring batches within 48 hours, expired batches awaiting disposal and products with five or fewer sellable units. The dashboard refreshes every 30 seconds while visible. Flash discounts require a staff decision and prices do not change automatically.


Staff can enter available units on the Add Product and Edit Product pages. Counts are shared by flavours, pickup and delivery. Regular checkout uses whole units. Milk plans can reserve half litres. Missing counts default to zero. Set counts separately in each environment. Local catalog sync excludes stock and reservation markers so test inventory cannot overwrite Atlas counts.

Checkout groups cart lines by product and uses a guarded MongoDB decrement for each listing. If a product runs short, the server returns HTTP 409. Replica sets and sharded deployments abort the transaction. Standalone deployments restore earlier deductions using the pending order ID. Staff edits check the previous count to avoid overwriting concurrent sales.

Stock is reserved before opening Razorpay. A definite setup rejection releases it. On replica sets, the reconciliation worker can release new abandoned reservations after 30 minutes following a provider check. Uncertain payments stay allocated. See the [expiry and late payment rules](docs/engineering.md#purchase-lifecycle). Check the provider receipt and rule out a later capture before releasing any such inventory. On standalone MongoDB a process crash can interrupt multi-product rollback. Inspect pending orders and matching listing `stockHolds` IDs before correcting counts. Each guard is atomic per product.

## Razorpay payment confirmation

Set RAZORPAY_WEBHOOK_SECRET separately from RAZORPAY_KEY_SECRET in the server environment. In the Razorpay dashboard for the matching test or live mode, enable payment.captured for the public HTTPS URL ending in /api/webhooks/razorpay and enter the same webhook secret. The old /webhooks/razorpay URL remains supported. Configure just one URL per environment.

Online checkout saves a pending order before opening Razorpay. A signed capture matching the amount, currency and provider order ID places it without a browser callback. The first capture event ID stays with the order in a unique sparse index. The checkout verification endpoint can also confirm a captured payment directly with Razorpay. Neither path credits a wallet. Forward the original JSON bytes and both Razorpay headers unchanged through any proxy.

The webhook checks HMAC-SHA256 over the raw body against `X-Razorpay-Signature` before parsing JSON. Preserve `x-razorpay-event-id` too. See [Razorpay webhook validation](https://razorpay.com/docs/webhooks/validate-test/).

Send a fresh random `Idempotency-Key` (UUID recommended, 16–128 letters, digits, underscores or hyphens) with each new `POST /orders`. Online orders require it. Legacy offline clients that omit it have no retry protection. The cart uses Web Crypto over HTTPS or localhost and keeps the key in session storage until confirmation. A different tab or cleared storage can start a separate checkout.

Retry with exactly the same JSON and account. MongoDB reserves the hashed key before Razorpay order creation. A replay returns the saved checkout or the final confirmation if already paid. A changed request gets HTTP 409. A 409 with `Retry-After` means setup is still pending.

If setup fails or times out, check the logged receipt reference in the matching Razorpay dashboard before retrying manually. The server keeps the reservation to prevent duplicate provider requests. If a provider order exists, verify the receipt, amount and INR currency before reconciling its ID with the pending record. Never mark it paid from the receipt alone.

Run `node --test test/razorpay.test.js` with local MongoDB to test simulated payments. The test uses GAVLEE_TEST_PORT if set.

## Security and development

Copy `.env.example` to `.env` for local configuration. Keep credentials out of Git and configure production secrets in Railway. Rotate any credentials previously committed to the repository.

### Authentication and payments

- Passwords use Node's asynchronous scrypt with a fresh 16-byte salt per password. Login derives the key again and compares it with `timingSafeEqual`.
- Login generates a random 32-byte token. The browser receives an HTTP-only, SameSite=Lax cookie marked Secure in production. MongoDB stores the SHA-256 digest and a seven-day expiry, so sessions survive restarts. Signing in replaces the previous session and logout clears it.
- Checkout verifies the HMAC-SHA256 signature over `order_id|payment_id` with the API secret. The server retrieves the payment from Razorpay and checks both IDs, captured status, the amount in paise and INR currency. Webhooks use a separate secret and the raw request bytes.

### HTTP middleware

Zod checks request shapes on POST and PUT endpoints. Account forms use a shared scalar-field check plus route-specific business rules. Webhooks verify the raw signature before parsing the event. Each server process limits login, signup, profile and tracking POSTs to 15 combined requests per IP per minute. Helmet sets response headers with CSP disabled for the existing inline scripts and payment and map integrations. Production request logs record method, status and latency without URLs or request bodies.

Checkout uses Node fetch to create Razorpay orders and retrieve payments directly. No SDK is required for these calls.

Run `npm run lint` before submitting changes. Use `npm run format` to rewrite server and test files with Prettier. Run `npm audit` to review dependency advisories.

### Inventor portrait

The optional INVENTOR_PHOTO_BASE64 variable contains a small JPEG encoded as raw Base64 (up to 65,536 characters). Without it, /inventor uses the private local display.jpg if available, then falls back to initials. Anyone viewing the page can copy the display image. Keep the original offline and out of public/.

For local development, put the variable in the ignored .env file. On macOS, copy just the display value with `base64 -i private-portrait/display.jpg | tr -d '\n' | pbcopy`. In Railway, open the web service's Variables tab, add INVENTOR_PHOTO_BASE64, paste the value and deploy the changes. Other hosts can supply the same runtime variable. Keep the value out of Git and build files.

### Manager and employee workspaces

Open the manager avatar for profile, staff, shifts, payroll, settings and activity. The manager logo opens the store dashboard. One live database represents one store. The branch ID is a label shared by its managers. Each demo manager starts with a Pune branch, twelve employees and current and previous month records. The five initial customer tickets are shared. Resolving them persists across restarts. Use Reset PIN on an employee to issue their first private credential. The manager name, phone, photo and duty status are read-only in the app. Use fictitious data in demo mode. Offline preview cannot save changes.

For live employee documents and payout instructions, generate a 32-byte key with `openssl rand -hex 32` and set STAFF_DATA_KEY in the runtime environment. Keep a secure backup outside Git and use the same key on all instances. Changing or losing the key prevents reading existing encrypted records. Only masked ID or licence images in JPEG/PNG up to 1 MB are supported. Names, contacts, pay rates and attendance remain ordinary database fields. Restrict database and backup access.

Staff sign in at /team using the generated login and one-time displayed PIN. Use a separate browser profile or sign the manager out before handing over a shared device. PIN resets and deactivation end employee sessions. Permissions apply to the employee’s own schedule, leave, paid slips and store notices. They never grant manager or POS authority.

Use IST dates. Assign one shift or weekly off per employee per day. Review uncovered shifts, enter overtime in minutes, and enter deliveries manually. Monthly salary uses the full base rate even in a partial month. Enter leave or lateness adjustments manually. Rate edits affect unpaid months. Review staff credit and bonus entries before payment. Recording an external payment locks that employee’s month, including attendance. No bank transfers are initiated. The activity view shows the most recent 150 entries and payout history shows the last 100 payments.
