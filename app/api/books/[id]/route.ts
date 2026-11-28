/**
 * One book.
 *
 * GET    → { book, available, answering }: the record with its threads,
 *          whether the PDF is still at its path, and the text streamed so
 *          far for answers still being generated.
 * PATCH  → { title?, path?, lastPage?, pageCount?, opened? }: rename, point
 *          at the PDF's new location, or save the reading position.
 * DELETE → remove the book and its threads. The PDF itself is untouched.
 */
import { BookInputError, parseBookUpdateInput } from "@/src/core";
import { books } from "@/src/server";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	const detail = books.get(id);
	if (!detail) return Response.json({ error: "Unknown book" }, { status: 404 });
	return Response.json(detail, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookUpdateInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.update(id, input);
}

export async function DELETE(_request: Request, ctx: Context): Promise<Response> {
	const { id } = await ctx.params;
	if (!books.remove(id)) return Response.json({ error: "Unknown book" }, { status: 404 });
	return Response.json({ ok: true });
}
