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

// The shell gives the server 30 seconds, but `npm run dev` first builds the
// core plugins, which can take longer on a busy machine. Wait here, with a
// budget of its own, so the shell's clock starts once the server answers.
const WAIT_MS = 180_000;
const started = Date.now();
for (;;) {
	try {
		await fetch(env.LH_DEV_URL, { signal: AbortSignal.timeout(5_000) });
		break; // any HTTP answer: Next's error pages must stay visible too
	} catch {
		if (Date.now() - started > WAIT_MS) {
			console.error(`The development server ${env.LH_DEV_URL} did not answer within ${WAIT_MS / 1000} s.`);
			process.exit(1);
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

const child = spawn(electron, ["."], { cwd: root, env, stdio: "inherit" });
child.on("error", (error) => {
	console.error(`Could not start Electron: ${error.message}`);
	process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => child.kill(signal));
}
