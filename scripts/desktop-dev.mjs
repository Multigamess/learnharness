// Starts the Electron dev shell against a running `next dev` server.
// A Node launcher instead of `LH_DEV_URL=... electron .` in package.json,
// because Windows' cmd.exe (npm's default script shell there) cannot parse
// a leading environment assignment.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
// The electron package exports the binary's path, downloading it first when
// its install script was skipped.
const electron = require("electron");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const env = { ...process.env, LH_DEV_URL: process.env.LH_DEV_URL || "http://localhost:3000" };
// Set by some tooling; it would make Electron start as plain Node.
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, ["."], { cwd: root, env, stdio: "inherit" });
child.on("error", (error) => {
	console.error(`Could not start Electron: ${error.message}`);
	process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
