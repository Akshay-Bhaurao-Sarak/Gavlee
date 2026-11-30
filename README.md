# Gavlee
![Logo for brand](public/readmemd.png)

🥛 **Gavlee is my ambitious brainchild and one of my major projects**, built with passion, creativity, and a vision to bring an idea to life. This repository will evolve with daily updates, improvements, and new ideas as I work towards making that vision a reality. 🚀

## Running the app

The app does not use accounts or sign-in. Product and order data are stored in MongoDB. Set `MONGODB_URI` if your database is not at `mongodb://127.0.0.1:27017/gavlee`, then run `npm run dev` or `npm start`.

## Deploying to Railway

Create a Railway service from this repository. In the service's **Variables** tab, add `MONGODB_URI` with the complete Atlas connection string from the private `.env` file, then review and deploy the staged variable change. If the service already has `MONGODB_PASSWORD`, the app uses it with the Gavlee Atlas database user and cluster. Railway uses `npm start`, listens on its injected `PORT`, and checks `/health` before promoting the deployment.
