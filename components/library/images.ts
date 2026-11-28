/**
 * Pictures the learner adds to a note (books wave): a pasted screenshot, a
 * dropped photo of a handwritten derivation, a figure from elsewhere. The
 * note routes take PNG or JPEG as base64, so anything the browser can decode
 * is redrawn into one of those, scaled down when it is larger than a note
 * needs.
 */
import { BOOK_IMAGE_MAX_BASE64_CHARS, type BookImageInput } from "@/src/core";

/** Longest side kept, in pixels: enough to read handwriting on a full-page photo. */
const MAX_SIDE_PX = 2000;
/** Well under the route's own limit, so a note with several pictures stays light. */
const TARGET_BASE64_CHARS = Math.min(BOOK_IMAGE_MAX_BASE64_CHARS, 3 * 1024 * 1024);

export async function imageInputFromFile(file: Blob): Promise<BookImageInput> {
	const bitmap = await createImageBitmap(file);
	try {
		const scale = Math.min(1, MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height, 1));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext("2d");
		if (!context) throw new Error("No canvas is available.");
		// Transparent pictures sit on white, like everything else beside the page.
		context.fillStyle = "#ffffff";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const encode = (mimeType: string, quality?: number) => canvas.toDataURL(mimeType, quality).split(",")[1] ?? "";
		// Screenshots and diagrams stay sharp as PNG; photos, and anything too heavy, become JPEG.
		if (file.type !== "image/jpeg") {
			const png = encode("image/png");
			if (png && png.length <= TARGET_BASE64_CHARS) return { mimeType: "image/png", data: png };
		}
		for (const quality of [0.9, 0.75, 0.6]) {
			const jpeg = encode("image/jpeg", quality);
			if (jpeg && jpeg.length <= TARGET_BASE64_CHARS) return { mimeType: "image/jpeg", data: jpeg };
		}
		throw new Error("The picture is too large.");
	} finally {
		bitmap.close();
	}
}
