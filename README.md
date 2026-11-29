# Gavlee
![Logo for brand](public/readmemd.png)

🥛 **Gavlee is my ambitious brainchild and one of my major projects**, built with passion, creativity, and a vision to bring an idea to life. This repository will evolve with daily updates, improvements, and new ideas as I work towards making that vision a reality. 🚀

## Running the app

The app does not use accounts or sign-in. Product and order data are stored in MongoDB. Set `MONGODB_URI` if your database is not at `mongodb://127.0.0.1:27017/gavlee`, then run `npm run dev` or `npm start`.

## Deploying to Render

Create a **Web Service** from this repository with `npm install` as the build command and `npm start` as the start command. In the service's **Environment** settings, add `MONGODB_URI` with the complete Atlas driver connection string. The URI must contain the Atlas database user's real password and `/gavlee` before the query string. Choose **Save and deploy** after changing the variable.

The server connects to Atlas before it starts accepting requests. A successful deployment log contains `MongoDB connected.` followed by `Server is listening to port ...`. If authentication fails, the deployment exits and the log reports the Atlas error instead of serving an empty catalog.
