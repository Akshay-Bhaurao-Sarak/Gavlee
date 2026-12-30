# Gavlee

![Gavlee](public/readmemd.png)

Gavlee is a web application for a dairy store. Customers can buy products, choose delivery or store pickup, and schedule regular milk deliveries. Store managers use the same application to handle orders, track perishable stock, answer customer queries and manage staff.

Delivery, pickup and scheduled milk orders draw from the same inventory. Gavlee tracks stock by batch and expiry date, reserves quantities at checkout and records payment and fulfilment status for each order.

[Hosted application](https://gavlee-production.up.railway.app) · [Local setup](#run-locally) · [Engineering notes](docs/engineering.md) · [API reference](docs/openapi.json)

## Run locally

Install **Node.js** (22.13 or later in the 22.x series, or 24+) and **MongoDB**. Start MongoDB on port 27017, then run these commands from the project folder.

```sh
npm ci
npm start
```

Open [localhost:8080](http://localhost:8080). Choose **Customer** or **Store Manager** and select **Click to Start**. For development, use `npm run dev` to restart the server when files change.

By default, Gavlee loads sample data into `gavlee_demo`. Browsing the catalogue and placing cash orders require no email or payment credentials. Use fictional details because store managers can see shared orders and support tickets.

If MongoDB is unavailable, the application opens a read-only preview. Saving changes and placing orders require a database connection.

## Features

### Customer

| Area | What you can do |
| --- | --- |
| Products | Search by name, browse suggestions, compare flavours and check availability. |
| Cart and checkout | Change quantities, review tax and shipping, choose pickup or delivery and pay online or in person. |
| Addresses | Save addresses, select a location on the map or use a different address for one delivery. |
| Orders | View order history, track deliveries, show a pickup QR code and reorder available products. |
| Milk subscriptions | Choose the quantity, delivery dates and daily or alternate-day schedule. Pause deliveries or set a price limit for automatic orders. |
| Wallet | Add funds through Razorpay, review subscription debits and receive eligible monthly cashback. |
| Account and support | Edit profile details and photos, recover account access, attach evidence to a ticket and reply to the store. |

### Store manager and staff

| Area | What you can do |
| --- | --- |
| Product catalogue | Add and edit products, prices, flavours, stock and pickup availability. |
| Inventory and batches | Filter by Available stock, Expiring soon, Reorder required or Expired stock. Check low stock separately. Open **Manage** to review batches, demand, suggested restocks, reserved quantities and wastage. Apply eligible discounts, restock or discard expired units. |
| Order queue | Review orders, assign riders and update delivery or pickup progress. |
| Milk subscriptions | Check customer schedules, quantities, addresses, subscription status and upcoming deliveries. |
| Payments and refunds | Inspect payment records, open linked orders and review eligible refunds, credits or replacements. |
| Support | Read customer messages, inspect attachments, reply, resolve or mark tickets invalid, and reopen closed tickets. |
| Staff and shifts | Manage employee profiles, roles and access. Record attendance, shifts, overtime, leave and store holidays. |
| Payroll and settings | Review wages, advances and payout records, update opening hours and review store activity. |

Employees sign in separately at [the team portal](http://localhost:8080/team) with their assigned login and PIN. Their role determines which actions they can perform.

## Order workflow

Customers select delivery or pickup at checkout. Managers process both types of orders in the order queue under **Inventory and Batches**.

| Fulfilment | Order progression |
| --- | --- |
| Home delivery | Confirmed → Packed → Out for delivery → Delivered |
| Store pickup | Confirmed → Packed → Ready for pickup → Picked up |

Delivery orders require a rider before dispatch. Customers can check the assigned rider and delivery status in their account.

For order issues, **My Orders → Get help with this order** links the order reference to a support ticket. Customers follow the conversation in **View Tickets**. Managers respond from **Support Tickets → Open Tickets**.

## Architecture

The browser requests a page from Express. The server checks access, reads or updates MongoDB through Mongoose, and renders HTML with EJS. Browser JavaScript handles interactions such as search suggestions, quantity changes, maps and checkout. Background jobs handle scheduled milk orders, payment checks and catalogue updates.

| Layer | Tools |
| --- | --- |
| Interface | EJS, Bootstrap, CSS, JavaScript |
| Server | Node.js, Express 5, Zod |
| Data and scheduling | MongoDB, Mongoose, node-cron |
| Integrations | Razorpay, Nodemailer, Google Maps, Leaflet, Photon |
| Testing and deployment | Node.js test runner, GitHub Actions, Docker, Railway |
| Monitoring | Health and readiness endpoints, Prometheus metrics, Grafana dashboard |

### Stock reservations and concurrent orders

Checkout combines quantities across flavours that share stock. MongoDB deducts units only if enough remain. If two customers request the last unit, only one deduction succeeds. The other checkout receives an HTTP 409 response so the customer can adjust the cart.

On a replica set or sharded cluster, a transaction groups the stock changes. On standalone MongoDB, the application attempts to restore earlier deductions if a later item fails. This fallback does not provide the same guarantees as a transaction.

### Batch allocation and restocking

Gavlee uses **first expiry, first out (FEFO)**. A min-heap helps choose the earliest usable batch. Expired units are excluded from available stock, and managers can review batches expiring within 48 hours.

The reorder estimate uses fulfilled sales from the last 14 complete days to predict three days of demand. For example, 28 units sold in 14 days gives an average of two per day and an estimated requirement of six units. With four units available and one at risk of expiring before it sells, Gavlee suggests ordering three more units.

### Payment confirmation and retries

Online checkout reserves stock and saves a pending order before opening Razorpay. An **idempotency key** identifies the checkout so a retry with the same request can return the original order. A signed payment webhook can confirm a captured payment even if the browser closes.

A definite payment setup rejection releases the reservation. When the payment outcome is uncertain, the application keeps the reservation while it checks the provider. On supported deployments, a background job reviews abandoned reservations after 30 minutes.

### Morning milk deliveries

In live mode, the scheduler checks eligible subscriptions every five minutes from 5:00 to 7:55 AM India time. A transaction records the wallet debit, stock deduction, delivery order and subscription run together. A unique account and delivery date combination prevents duplicate daily orders across server instances.

Automatic plans receive a 3.5% discount. Eligible monthly wallet plans also earn 5% cashback on successful discounted debits. If funds or stock are insufficient, the scheduler retries within the morning delivery window.

### Search and account security

- A trie supports prefix search. A least recently used (LRU) cache stores up to 100 product entries for 60 seconds. Account details and rendered pages stay outside this cache.
- Live accounts use salted scrypt password hashes, email verification codes and HTTP-only session cookies. The database stores a digest of each session token.
- Server-side role checks restrict manager and employee actions. Request validation, rate limits and security headers provide additional protection.

## Configuration

For custom settings, copy [`.env.example`](.env.example) to a local `.env` file if one does not already exist. Keep credentials out of version control. Restart the application after changing settings.

| Setting | Purpose |
| --- | --- |
| `AUTH_MODE` | Defaults to `demo`. Set to `live` for verified accounts and the separate `gavlee` database. |
| `MONGODB_URI`, `PORT` | Override the local MongoDB connection and application port. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Send verification and account recovery emails in live mode. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Configure online payments. Use separate API and webhook secrets and matching test or live credentials. |
| `GOOGLE_MAPS_BROWSER_KEY` | Enable interactive Google Maps and Places. Restrict the browser key to the required APIs and allowed website origins. |
| `STAFF_DATA_KEY` | Protect live employee documents and payout details. Generate a key with `openssl rand -hex 32` and keep a secure backup. |
| `MILK_SCHEDULER`, `PAYMENT_RECONCILIATION`, `CATALOG_WATCH` | Control scheduled deliveries, payment checks and catalogue change monitoring. |
| `METRICS_TOKEN` | Protect access to monitoring data. |
| `INVENTOR_PHOTO_BASE64` | Optional JPEG portrait for the Inventor page. The portrait is visible to visitors. |

### Live deployment notes

- Use HTTPS and configure SMTP before enabling live accounts. A database administrator assigns the `staff` or `admin` role to a trusted account after verifying its identity.
- Use a MongoDB replica set or sharded cluster for automatic milk billing. Standalone MongoDB supports manual schedules. The default configuration disables automatic billing and real charges.
- Configure Razorpay to send `payment.captured` events to `/api/webhooks/razorpay` on the public HTTPS host. Verify the integration with test credentials before accepting payments.
- Review [the Atlas sync script](init/sync-listings-to-atlas.js) before connecting a local live-mode instance to Atlas. Local catalogue edits can be copied to the remote database.
- The repository includes a [Dockerfile](Dockerfile) and [Railway configuration](railway.json). Check `/health` for server status and `/ready` for database connectivity, transaction support and scheduler status.

## Testing and verification

Use a local test database. The integration tests default to port 27017. Set `GAVLEE_TEST_PORT` for a different port and `MILK_TEST_PORT` for a local replica set to include milk transaction tests.

| Command | Purpose |
| --- | --- |
| `npm test` | Run the automated tests for accounts, orders, payments, inventory, subscriptions, tickets and workforce features. |
| `npm run verify:cluster` | Check concurrent checkout across two application servers. |
| `npm run verify:outage` | Check behaviour during a database interruption. |
| `npm run benchmark` | Measure application performance under load. |
| `npm run benchmark:milk` | Measure scheduled milk order processing. |

The [CI workflow](.github/workflows/ci.yml) runs tests with a line coverage threshold, checks concurrent checkout, builds the Docker image and checks container startup. See the [verification report](docs/verification.md) for recorded results and limitations.

## Project structure

| Path | Contents |
| --- | --- |
| [app.js](app.js) | Application startup, middleware, catalogue and checkout routes |
| [routes/](routes/) | Accounts, staff operations, payments, wallet, attachments and workforce |
| [models/](models/) | MongoDB schemas and indexes |
| [utils/](utils/) | Inventory planning, search, validation, locations, payroll and shared logic |
| [jobs/](jobs/) | Milk scheduling, payment reconciliation and catalogue monitoring |
| [views/](views/) and [public/](public/) | Page templates, styles, browser scripts and images |
| [init/](init/) | Sample data and database setup tools |
| [test/](test/) and [scripts/](scripts/) | Automated tests, benchmarks and verification scripts |
| [docs/](docs/) | Engineering notes, API specification, verification results and [Grafana dashboard](docs/grafana.json) |

## Author and licence

Developed by **Akshay Bhaurao Sarak**. Released under the [MIT License](LICENSE).
