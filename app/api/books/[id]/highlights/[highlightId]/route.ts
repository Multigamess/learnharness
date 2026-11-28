/**
 * One highlight.
 *
 * PATCH  → { color }: change its ink.
 * DELETE → remove it.
 */
import { BookInputError, parseBookHighlightUpdate } from "@/src/core";
import { books } from "@/src/server";

type Context = { params: Promise<{ id: string; highlightId: string }> };

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id, highlightId } = await ctx.params;
	let input;
	try {
		input = parseBookHighlightUpdate(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.updateHighlight(id, highlightId, input.color);
}

export async function DELETE(_request: Request, ctx: Context): Promise<Response> {
	const { id, highlightId } = await ctx.params;
	return books.deleteHighlight(id, highlightId);
}
