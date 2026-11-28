/**
 * Browsing the computer for a PDF to add to the Library (books wave).
 *
 * A plain browser cannot hand a web page a file's path, and a book is a
 * path, not a copy. So the page asks this server, which runs on the same
 * machine, what a folder holds: its subfolders and its PDFs, nothing else.
 *
 * Read-only, and under the same guard as every other learner-file access:
 * protected locations (credentials, sensitive home folders) and, when the
 * learner restricted file access, anything outside the allowed folders are
 * refused. Hidden and system entries are not listed, and links are not
 * followed.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { BookBrowseEntry, BookBrowseListing } from "../core/books.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import { books } from "./books.ts";

/** More entries than this in one folder and the listing says it is partial. */
export const BOOK_BROWSE_MAX_ENTRIES = 2000;

export class BookBrowseError extends Error {}

export interface BookBrowseDeps {
	/** Checked canonical location for a path; throws to refuse. */
	resolvePath: (input: string) => string;
	home: string;
	platform: NodeJS.Platform;
	/** Paths already in the library, to mark them. */
	known: () => string[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const isHidden = (name: string) => name.startsWith(".") || name.startsWith("$") || name === "System Volume Information";

function isDirectory(target: string): boolean {
	try { return fs.statSync(target).isDirectory(); } catch { return false; }
}

/** Where browsing can start: the learner's usual folders, then the drives. */
export function browsePlaces(deps: Pick<BookBrowseDeps, "home" | "platform">): BookBrowseEntry[] {
	const places: BookBrowseEntry[] = [];
	const add = (name: string, target: string) => { if (isDirectory(target) && !places.some((place) => place.path === target)) places.push({ name, path: target }); };
	add("Home", deps.home);
	for (const folder of ["Desktop", "Documents", "Downloads"]) {
		add(folder, path.join(deps.home, folder));
		// A cloud-synced profile keeps these one level down.
		add(`${folder} (OneDrive)`, path.join(deps.home, "OneDrive", folder));
	}
	if (deps.platform === "win32") {
		for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") add(`${letter}:`, `${letter}:\\`);
	} else add("/", "/");
	return places;
}

/** What one folder holds for the Library: subfolders and PDFs. `dir` null = only the starting places. */
export function listPdfFolder(dir: string | null, deps: BookBrowseDeps): BookBrowseListing {
	const places = browsePlaces(deps);
	if (dir === null) return { path: null, parent: null, places, folders: [], files: [], truncated: false };
	if (!path.isAbsolute(dir)) throw new BookBrowseError("Give the folder's full path, starting from the drive or root folder.");
	let resolved: string;
	try {
		resolved = deps.resolvePath(dir);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") throw new BookBrowseError("This folder no longer exists.");
		throw new BookBrowseError(err instanceof Error && !code ? "This location is protected and cannot be browsed." : "This folder cannot be opened.");
	}
	let entries: fs.Dirent[];
	try {
		if (!fs.statSync(resolved).isDirectory()) throw new BookBrowseError("That path is a file, not a folder.");
		entries = fs.readdirSync(resolved, { withFileTypes: true });
	} catch (err) {
		if (err instanceof BookBrowseError) throw err;
		const code = (err as NodeJS.ErrnoException).code;
		throw new BookBrowseError(code === "ENOENT" ? "This folder no longer exists." : "This folder cannot be read.");
	}
	const sameCase = deps.platform === "win32" ? (value: string) => value.toLowerCase() : (value: string) => value;
	const known = new Set(deps.known().map(sameCase));
	const folders: BookBrowseListing["folders"] = [];
	const files: BookBrowseListing["files"] = [];
	let truncated = false;
	for (const entry of entries) {
		if (isHidden(entry.name)) continue;
		if (folders.length + files.length >= BOOK_BROWSE_MAX_ENTRIES) { truncated = true; break; }
		const full = path.join(resolved, entry.name);
		if (entry.isDirectory()) {
			// A protected folder is simply not offered.
			try { deps.resolvePath(full); } catch { continue; }
			folders.push({ name: entry.name, path: full });
		} else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
			try {
				const stat = fs.statSync(full);
				files.push({ name: entry.name, path: full, size: stat.size, modified: stat.mtime.toISOString(), inLibrary: known.has(sameCase(full)) });
			} catch { /* gone between the listing and the stat */ }
		}
	}
	const parent = path.dirname(resolved);
	return { path: resolved, parent: parent === resolved ? null : parent, places, folders: folders.sort(byName), files: files.sort(byName), truncated };
}

/** GET /api/books/browse?path=…: the listing, or why the folder cannot be listed. */
export function browseForBooks(dir: string | null): Response {
	try {
		const listing = listPdfFolder(dir, {
			resolvePath: (input) => resolveSourcePath(input), home: os.homedir(), platform: process.platform,
			known: () => books.list().map((book) => book.path),
		});
		return Response.json(listing, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		if (err instanceof BookBrowseError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
}
