/**
 * LhMark — the app mark (the fork's logo, 2026-11-28), inlined as JSX so it
 * rides along with the components (no network fetch, recolorable, crisp at
 * any size). The drawing of build/icon-flat.svg without its squircle: a
 * small knowledge graph, four nodes and their edges, in the strong line ink
 * (white in dark, the foreground in light).
 * Square viewBox with no padding: sizing/padding is the consumer's job.
 *
 * Replaces the "LH" wordmark text in the sidebar band (also the traffic-light
 * gutter's resident in the merged desktop chrome).
 */
const NODES = [
	[400, 430, 78],
	[664, 340, 50],
	[640, 664, 62],
	[346, 700, 44],
] as const;

export function LhMark({ className = "" }: { className?: string }) {
	return (
		<svg viewBox="281 290 454 454" className={className} aria-hidden="true" style={{ fill: "var(--lh-line-strong)" }}>
			<path
				d="M400 430 L 664 340 M400 430 L 640 664 M664 340 L 640 664 M400 430 L 346 700"
				fill="none"
				strokeWidth={40}
				strokeLinecap="round"
				style={{ stroke: "var(--lh-line-strong)" }}
			/>
			{NODES.map(([cx, cy, r]) => (
				<circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />
			))}
		</svg>
	);
}
