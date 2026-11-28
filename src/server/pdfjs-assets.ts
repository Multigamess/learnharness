/**
 * The browser reader's pdf.js runtime files (books wave), served from the
 * installed `pdfjs-dist` package: the worker script, and the CMaps, standard
 * fonts, wasm image decoders and ICC profiles the worker fetches on demand.
 * Scanned books need the wasm decoders (JBIG2, JPEG 2000) to show anything.
 *
 * These are public package files, not learner data, and the worker fetches
 * them itself — so the route lives OUTSIDE `/api`, whose desktop capability
 * header is only attached to main-frame requests. Access is a fixed
 * allowlist of directories and extensions; nothing else under node_modules
 * is reachable.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

/** directory → extension → content type. */
const ALLOWED: Record<string, Record<string, string>> = {
	build: { ".mjs": "text/javascript; charset=utf-8" },
	cmaps: { ".bcmap": "application/octet-stream" },
	standard_fonts: { ".pfb": "application/octet-stream", ".ttf": "font/ttf" },
	wasm: { ".wasm": "application/wasm", ".js": "text/javascript; charset=utf-8" },
	iccs: { ".icc": "application/vnd.iccprofile" },
};
/** Only the worker is served from build/, never the whole library. */
const BUILD_FILES = new Set(["pdf.worker.min.mjs"]);
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function packageRoot(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.root, "node_modules", "pdfjs-dist");
}

export function pdfjsAsset(segments: readonly string[]): Response {
	const notFound = () => new Response("Not found", { status: 404 });
	if (segments.length !== 2) return notFound();
	const [directory, name] = segments as [string, string];
	const types = Object.hasOwn(ALLOWED, directory) ? ALLOWED[directory] : undefined;
	if (!types || !SAFE_NAME.test(name) || name.includes("..")) return notFound();
	const contentType = types[path.extname(name).toLowerCase()];
	if (!contentType || (directory === "build" && !BUILD_FILES.has(name))) return notFound();
	let bytes: Buffer;
	try {
		bytes = fs.readFileSync(/* turbopackIgnore: true */ path.join(packageRoot(), directory, name));
	} catch {
		return notFound();
	}
	return new Response(new Uint8Array(bytes), {
		headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
	});
}
