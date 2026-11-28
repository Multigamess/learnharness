/**
 * pdf.js runtime files for the in-app reader: the worker script and the
 * CMaps, fonts, wasm decoders and ICC profiles it fetches. Deliberately
 * outside `/api` — see src/server/pdfjs-assets.ts.
 */
import { pdfjsAsset } from "@/src/server";

export async function GET(_request: Request, ctx: { params: Promise<{ file: string[] }> }): Promise<Response> {
	const { file } = await ctx.params;
	return pdfjsAsset(file);
}
