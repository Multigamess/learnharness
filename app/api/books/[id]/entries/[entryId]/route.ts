/**
 * One bank entry.
 *
 * PATCH  → { kind?, label?, title?, statement? }: correct what the transcription got wrong.
 * DELETE → remove it from the bank. Recall threads already written are kept.
 */
import { BookInputError, parseBookEntryUpdate } from "@/src/core";
import { books } from "@/src/server";

type Context = { params: Promise<{ id: string; entryId: string }> };

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id, entryId } = await ctx.params;
	let input;
	try {
		input = parseBookEntryUpdate(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.updateEntry(id, entryId, input);
}

export async function DELETE(_request: Request, ctx: Context): Promise<Response> {
	const { id, entryId } = await ctx.params;
	return books.deleteEntry(id, entryId);
}
