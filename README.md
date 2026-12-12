# Gavlee
![Logo for brand](public/readmemd.png)

🥛 **Gavlee is my ambitious brainchild and one of my major projects**, built with passion, creativity, and a vision to bring an idea to life. This repository will evolve with daily updates, improvements, and new ideas as I work towards making that vision a reality. 🚀

## Running the app

Checkout works with or without an account. MongoDB stores accounts, products and orders. Set `MONGODB_URI` if your database is not at `mongodb://127.0.0.1:27017/gavlee`, then run `npm run dev` or `npm start`.

Run `npm run db:shell` to open MongoShell on the same MongoDB connection and `gavlee` database as the app uses with those environment variables. For example, run `db.listings.find({ title: /^general 2$/i })` in the shell.

### Local MongoDB changes and Atlas

With the Gavlee Atlas URI configured, the app writes its product and order changes directly to Atlas. While the local app is running, it also checks the local `gavlee` database about every 30 seconds for changes made outside the app. This covers document inserts, edits and deletes. The first pass copies missing documents and records matching documents. Existing Atlas documents that differ are left in place and reported as conflicts. The sync is one-way and skips database and collection drops.

The local checkpoint is ignored by Git. Keep it in place so the next run can distinguish edits from the initial copy. Start the app with `npm run dev` or run a single pass with `node --env-file=.env init/sync-listings-to-atlas.js`. Other local databases and the backup folder are outside the sync.

## Deploying to Railway

Create a Railway service from this repository. In the service's **Variables** tab, add `MONGODB_URI` with the complete Atlas connection string from the private `.env` file, then review and deploy the staged variable change. If the service already has `MONGODB_PASSWORD`, the app uses it with the Gavlee Atlas database user and cluster. Railway uses `npm start`, listens on its injected `PORT`, and checks `/health` before promoting the deployment.

## Customer accounts and store staff

Use the round avatar beside the cart to create an account or log in. Each account has one active session lasting seven days. Production cookies require HTTPS. Guests can check out without registering. Track Delivery appears only for signed-in customers with active delivery items. Pickup-only orders stay in My Orders. Only orders placed while signed in appear in My Orders. Reorder adds current catalog items to the cart for review.

New accounts are customers. To enable the Store Dashboard, a database administrator can assign the role `staff` or `admin` to a trusted account in the `accounts` collection after independently checking its identity. The dashboard covers active order status updates, morning milk schedules and support reports. It does not replace the existing product routes or restrict their access.

Milk schedules are handled manually by store staff. Notification preferences are saved without sending messages. The wallet displays the stored balance in rupees and saves only last-four payment reminders. Razorpay handles online checkout. There is no wallet funding, automatic billing or saved payment token integration.

Run `node --test test/account.test.js` with a local MongoDB instance listening on port 27017. Set `GAVLEE_TEST_PORT` to choose a different local port. The test creates and removes a separate, randomly named database.

## Delivery locations

Signup requires a home address. Login only requires email and password. A saved address appears as text at checkout. Maps open after a location search or suggestion selection. Use the navbar location button to change home or select a drop point for the next delivery. Checkout lets the customer switch between them. Store pickup needs no address and leaves the temporary address intact.

Google Maps shows the selected coordinates in hybrid view with satellite imagery, road names and points of interest. Google Places supplies India-based suggestions after three characters. Selecting a suggestion positions the pin. Without a browser key, the embedded Google preview shows the pin and Adjust pin opens a Leaflet and OpenStreetMap picker. Choosing a point returns to Google satellite view.

For dragging directly on satellite imagery, enable the Google Maps JavaScript API and Places API (New) and set GOOGLE_MAPS_BROWSER_KEY in the server environment. Restrict this browser-visible key to those APIs and the site's HTTP referrers. Set GOOGLE_MAPS_MAP_ID to your JavaScript map ID in production. The development default is DEMO_MAP_ID. Restart the app after setting these values. Keep credentials out of tracked files.

Gavlee sends locality searches and selected map coordinates to Photon for geocoding. Enter private building details in the separate street field. The server accepts locations resolved to India, and asks customers to retry ambiguous or unavailable searches. This is country-level validation, not proof of doorstep serviceability. Map search and tiles need an internet connection. For higher traffic, configure PHOTON_URL with a dedicated Photon server.

## Razorpay payment confirmation

Set RAZORPAY_WEBHOOK_SECRET separately from RAZORPAY_KEY_SECRET in the server environment. In the Razorpay dashboard for the matching test or live mode, enable payment.captured for the public HTTPS URL ending in /api/webhooks/razorpay and enter the same webhook secret. The old /webhooks/razorpay URL remains supported. Configure just one URL per environment.

Online checkout saves a pending order before opening Razorpay. A signed capture matching the amount, currency and provider order ID places it without a browser callback. The first capture event ID stays with the order in a unique sparse index. The checkout verification endpoint can also confirm a captured payment directly with Razorpay. Neither path credits a wallet. Forward the original JSON bytes and both Razorpay headers unchanged through any proxy.

Run `node --test test/razorpay.test.js` with local MongoDB to test simulated payments. The test uses GAVLEE_TEST_PORT if set.
