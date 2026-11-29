/**
 * One exercise.
 *
 * PATCH  → { status }: "todo", "done" or "review". Answers { progress }.
 * DELETE → take it off the list. One found in the text stays off when the
 *          text is searched again. Answers { progress }.
 */
import { BookInputError, parseBookExerciseUpdate } from "@/src/core";
import { books } from "@/src/server";

type Context = { params: Promise<{ id: string; exerciseId: string }> };

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	const { id, exerciseId } = await ctx.params;
	let input;
	try {
		input = parseBookExerciseUpdate(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.markExercise(id, exerciseId, input.status);
}

export async function DELETE(_request: Request, ctx: Context): Promise<Response> {
	const { id, exerciseId } = await ctx.params;
	return books.removeExercise(id, exerciseId);
}
