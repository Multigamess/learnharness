/** POST → { label, page }: add an exercise the text search missed. Answers { progress }. */
import { BookInputError, parseBookExerciseInput } from "@/src/core";
import { books } from "@/src/server";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	let input;
	try {
		input = parseBookExerciseInput(await request.json().catch(() => null));
	} catch (err) {
		if (err instanceof BookInputError) return Response.json({ error: err.message }, { status: 400 });
		throw err;
	}
	return books.addExercise(id, input);
}
