/**
 * A PDF sent by the browser (books wave).
 *
 * A web page cannot hand over a file's path, but it can hand over the file:
 * it arrives here in pieces and becomes the new book's own copy.
 *
 * POST ?id=<upload id>&name=<file name>&offset=<n>&total=<size>[&courseId=…]
 *   body: the bytes from `offset`, at most BOOK_UPLOAD_CHUNK_BYTES of them.
 *   → { received } while pieces remain; { book, existing } after the last one.
 *
 * Pieces keep every request under the proxy's body limit, whatever the
 * book's size.
 */
import { BOOK_UPLOAD_CHUNK_BYTES, BookInputError, parseBookUploadInput } from "@/src/core";
import { books } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
	let input;
	try {
		input = parseBookUploadInput(new URL(request.url).searchParams);
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	if (Number(request.headers.get("content-length") ?? 0) > BOOK_UPLOAD_CHUNK_BYTES) return Response.json({ error: "This piece is too large." }, { status: 413 });
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.length > BOOK_UPLOAD_CHUNK_BYTES) return Response.json({ error: "This piece is too large." }, { status: 413 });
	return books.upload(input, bytes);
}
