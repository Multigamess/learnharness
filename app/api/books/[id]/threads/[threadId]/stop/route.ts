/** POST → stop the thread's running answer; the partial reply is kept. */
import { books } from "@/src/server";

export async function POST(_request: Request, ctx: { params: Promise<{ id: string; threadId: string }> }): Promise<Response> {
	const { id, threadId } = await ctx.params;
	return Response.json({ stopped: books.stop(id, threadId) });
}
