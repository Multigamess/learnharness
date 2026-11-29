/** A thin bar for how far through a book or a sheet the learner is. */
export function ProgressBar({ value, label, className = "" }: { value: number; label: string; className?: string }) {
	const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
	return (
		<div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
			className={`h-1.5 overflow-hidden rounded-full bg-muted ${className}`}>
			<div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} />
		</div>
	);
}
