/**
 * The library (books wave).
 *
 * GET  → { books }: every book, most recently opened first.
 * POST → add a book by path: { path, title? }. The PDF is referenced, never
 *        copied. Adding a file that is already in the library returns that
 *        book with `existing: true`.
 *
 * Thin wrapper over the server barrel (the import law).
 */
import { BookInputError, parseBookAddInput } from "@/src/core";
import { books } from "@/src/server";

export async function GET(): Promise<Response> {
	return Response.json({ books: books.list() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
	let input;
	try {
		input = parseBookAddInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.add(input);
}
