const { spawnSync } = require("node:child_process");
const { databaseUri, databaseName } = require("../database-config.js");

const shell = spawnSync("mongosh", [
    "--nodb",
    "--shell",
    "--eval",
    "db = connect(process.env.GAVLEE_SHELL_URI).getSiblingDB(process.env.GAVLEE_SHELL_DATABASE)",
], {
    stdio: "inherit",
    env: {
        ...process.env,
        GAVLEE_SHELL_URI: databaseUri(),
        GAVLEE_SHELL_DATABASE: databaseName,
    },
});

if (shell.error) console.error(`Could not start mongosh: ${shell.error.message}`);
process.exitCode = shell.status ?? 1;
