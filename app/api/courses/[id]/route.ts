/** GET → { course, books, sessions, unfiled }: one course's material and sessions. */
import { getCourse } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	try {
		const detail = getCourse(id);
		if (!detail) return Response.json({ error: "Unknown course" }, { status: 404 });
		return Response.json(detail, { headers: { "Cache-Control": "no-store" } });
	} catch {
		return Response.json({ error: "Could not read the course." }, { status: 500 });
	}
}
