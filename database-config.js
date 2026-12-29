function databaseUri() {
    const uri = process.env.MONGODB_URI?.trim();
    if (uri) return uri;

    const atlasPassword = process.env.MONGODB_PASSWORD;
    if (atlasPassword) {
        const username = encodeURIComponent(process.env.MONGODB_USERNAME || "akshay9680952_db_user");
        const password = encodeURIComponent(atlasPassword);
        const clusterHost = process.env.MONGODB_CLUSTER_HOST || "cluster0.3ysk7ac.mongodb.net";
        return `mongodb+srv://${username}:${password}@${clusterHost}/gavlee?retryWrites=true&w=majority&appName=Gavlee`;
    }

    if (process.env.NODE_ENV === "production") {
        throw new Error("Set MONGODB_URI or MONGODB_PASSWORD to connect to MongoDB Atlas.");
    }
    return "mongodb://127.0.0.1:27017/gavlee";
}

function databaseUriSource() {
    if (process.env.MONGODB_URI?.trim()) return "MONGODB_URI";
    if (process.env.MONGODB_PASSWORD) return "MONGODB_PASSWORD";
    return process.env.NODE_ENV === "production" ? "unset" : "local default";
}

module.exports = { databaseUri, databaseUriSource, databaseName: "gavlee" };
