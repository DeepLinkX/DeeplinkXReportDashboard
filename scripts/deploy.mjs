import { execFileSync } from "node:child_process";

const git = (...args) => execFileSync("git", args, {encoding:"utf8"}).trim();
const commit = git("rev-parse","HEAD");
const dirty = git("status","--porcelain") ? " (local changes)" : "";
// Wrangler records the message on the version and prints its ID after deployment.
execFileSync("wrangler",["deploy","--message", "dashboard "+commit+dirty,...process.argv.slice(2)], {stdio:"inherit"});
