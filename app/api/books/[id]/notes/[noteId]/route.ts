/**
 * One note.
 *
 * PATCH  → { text?, addImages?, removeImages? }: rewrite the text, add
 *          pictures (PNG or JPEG, base64) or take some out. Answers { note }.
 * DELETE → remove the note and the pictures only it used.
 */
import { BookInputError, parseBookNoteUpdate } from "@/src/core";
import { books } from "@/src/server";

type Context = { params: Promise<{ id: string; noteId: string }> };

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id, noteId } = await ctx.params;
	let input;
	try {
		input = parseBookNoteUpdate(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.updateNote(id, noteId, input);
}

export async function DELETE(_request: Request, ctx: Context): Promise<Response> {
	const { id, noteId } = await ctx.params;
	return books.deleteNote(id, noteId);
}
