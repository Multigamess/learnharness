/**
 * Browse the computer for a PDF to add (books wave).
 *
 * GET ?path=<absolute folder> → { path, parent, places, folders, files, truncated }:
 * the folder's subfolders and PDFs. Without `path`, only the starting places.
 * Read-only, and under the learner-file guard.
 */
import { browseForBooks } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
	const dir = new URL(request.url).searchParams.get("path");
	return browseForBooks(dir && dir.trim() ? dir.trim().slice(0, 4096) : null);
}
