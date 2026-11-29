"use client";

/**
 * Follow a growing answer at the bottom of a scroller, the way a chat does,
 * without fighting the reader. It follows while the reader is at the bottom;
 * as soon as they scroll up (wheel, touchpad, keys or scrollbar) it lets go,
 * and it follows again once they are back at the bottom. `restart` follows
 * again wherever they are: pass something that changes when the learner sends
 * a message, so their question and its answer come into view.
 *
 * Deciding by the distance to the bottom at each new piece of text pulled the
 * reader back down while they were scrolling up through the last couple of
 * hundred pixels: the view flickered between their scroll and the answer.
 */
import { useCallback, useLayoutEffect, useRef, type RefObject, type UIEvent, type WheelEvent } from "react";

/** Closer than this to the bottom counts as at the bottom (rounding, zoomed layouts). */
const AT_BOTTOM_PX = 8;

export function useFollowBottom(
	scroller: RefObject<HTMLElement | null>,
	/** What grows: the scroller is brought to the bottom after each change, while following. Fixed length. */
	content: readonly unknown[],
	restart?: unknown,
): { onScroll: (event: UIEvent<HTMLElement>) => void; onWheel: (event: WheelEvent<HTMLElement>) => void } {
	const following = useRef(true);
	// Declared first: on a new message of the learner's, follow again before the content is placed.
	useLayoutEffect(() => {
		following.current = true;
	}, [restart]);
	useLayoutEffect(() => {
		const element = scroller.current;
		if (element && following.current) element.scrollTop = element.scrollHeight;
		// The content is listed so the scroller follows each change of it.
	}, [scroller, ...content]);
	const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
		const element = event.currentTarget;
		following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= AT_BOTTOM_PX;
	}, []);
	// A wheel or touchpad scroll up lets go at once, before the scroll it starts is even
	// reported: the next piece of text must not pull the reader back down.
	const onWheel = useCallback((event: WheelEvent<HTMLElement>) => {
		if (event.deltaY < 0) following.current = false;
	}, []);
	return { onScroll, onWheel };
}
