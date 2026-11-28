import { notFound } from "next/navigation";
import { BookReader } from "@/components/library/book-reader";
import { isBookId } from "@/src/core";
import { books } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function BookPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!isBookId(id) || !books.get(id)) notFound();
	return <BookReader key={id} bookId={id} />;
}
