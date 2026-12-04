import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { unrefElement, useResizeObserver, type MaybeElementRef } from '@vueuse/core';

interface HeaderPosition {
	/** From the bottom of the scroll area to the bottom of the header. */
	bottom: number;
	height: number;
	/** From the left of the scroll area to the right edge of the header. */
	end: number;
	/** The space that the host reserves at the end of the scroll area. */
	reservedEnd: number;
}

/**
 * Puts the scroll-to-bottom button of `N8nChatScrollArea` on the same line as a
 * header row above the composer, so the header does not need a row of its own.
 * The button stays centered, and moves right only as far as it must to clear
 * the header in a narrow chat. The messages fade out at the bottom of the
 * header, so they show behind the header and the button, as they do behind the
 * button in other chats.
 *
 * Bind the result as the style of the scroll area.
 */
export function useScrollButtonBesideHeader(
	scrollArea: MaybeElementRef,
	header: MaybeRefOrGetter<HTMLElement | null | undefined>,
) {
	const position = ref<HeaderPosition | null>(null);

	function measure() {
		const area = unrefElement(scrollArea);
		const row = toValue(header);
		if (!area || !row) {
			position.value = null;
			return;
		}

		const areaRect = area.getBoundingClientRect();
		const rowRect = row.getBoundingClientRect();
		const reservedEnd = getComputedStyle(area).getPropertyValue(
			'--n8n-chat-scroll-area--x-offset--end',
		);
		position.value = {
			bottom: areaRect.bottom - rowRect.bottom,
			height: rowRect.height,
			end: rowRect.right - areaRect.left,
			reservedEnd: Number.parseFloat(reservedEnd) || 0,
		};
	}

	// The parent resizes when the composer grows, which moves the header.
	useResizeObserver(
		computed(() => [unrefElement(scrollArea), toValue(header), toValue(header)?.parentElement]),
		measure,
	);

	return computed(() => {
		if (!position.value) return undefined;
		const { bottom, height, end, reservedEnd } = position.value;
		// The button is `--height--md` square. The scroll area adds an `--spacing--xs`
		// bottom margin to it and centers it between the start and end offsets.
		return {
			'--n8n-chat-scroll-area--y-offset': `calc(${bottom + height / 2}px - var(--height--md) / 2 - var(--spacing--xs))`,
			'--n8n-chat-scroll-area--x-offset--start': `max(0px, calc(2 * (${end}px + var(--spacing--xs) + var(--height--md) / 2) - 100% + ${reservedEnd}px))`,
			'--n8n-chat-scroll-area--fade-end': `${bottom}px`,
		};
	});
}
