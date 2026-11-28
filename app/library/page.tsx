import { LibraryScreen } from "@/components/library/library-screen";

// The list is disk state read by the client on every visit.
export const dynamic = "force-dynamic";

export default function LibraryPage() {
	return <LibraryScreen />;
}
