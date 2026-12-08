# Gavlee
![Logo for brand](public/readmemd.png)

🥛 **Gavlee is my ambitious brainchild and one of my major projects**, built with passion, creativity, and a vision to bring an idea to life. This repository will evolve with daily updates, improvements, and new ideas as I work towards making that vision a reality. 🚀

## Running the app

The app does not use accounts or sign-in. Product and order data are stored in MongoDB. Set `MONGODB_URI` if your database is not at `mongodb://127.0.0.1:27017/gavlee`, then run `npm run dev` or `npm start`.

Run `npm run db:shell` to open MongoShell on the same MongoDB connection and `gavlee` database as the app uses with those environment variables. For example, run `db.listings.find({ title: /^general 2$/i })` in the shell.

### Local MongoDB changes and Atlas

With the Gavlee Atlas URI configured, the app writes its product and order changes directly to Atlas. While the local app is running, it also checks the local `gavlee` database about every 30 seconds for changes made outside the app. This covers document inserts, edits and deletes. The first pass copies missing documents and records matching documents. Existing Atlas documents that differ are left in place and reported as conflicts. The sync is one-way and skips database and collection drops.

The local checkpoint is ignored by Git. Keep it in place so the next run can distinguish edits from the initial copy. Start the app with `npm run dev` or run a single pass with `node --env-file=.env init/sync-listings-to-atlas.js`. Other local databases and the backup folder are outside the sync.

## Deploying to Railway

Create a Railway service from this repository. In the service's **Variables** tab, add `MONGODB_URI` with the complete Atlas connection string from the private `.env` file, then review and deploy the staged variable change. If the service already has `MONGODB_PASSWORD`, the app uses it with the Gavlee Atlas database user and cluster. Railway uses `npm start`, listens on its injected `PORT`, and checks `/health` before promoting the deployment.
