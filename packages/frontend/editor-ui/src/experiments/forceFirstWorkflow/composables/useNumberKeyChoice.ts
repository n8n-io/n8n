import { onBeforeUnmount, onMounted, type Ref } from 'vue';

/**
 * Lets the keys 1 to 9 pick the option at that position, as long as the user is not typing and the
 * options are on screen.
 */
export function useNumberKeyChoice(
	group: Ref<HTMLElement | undefined>,
	choose: (index: number) => void,
	/** A group that is not active leaves the key alone, so the active group can take it. */
	isActive: () => boolean = () => true,
) {
	function onKeydown(event: KeyboardEvent) {
		if (
			!isActive() ||
			event.defaultPrevented ||
			event.repeat ||
			event.isComposing ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			!/^[1-9]$/.test(event.key)
		) {
			return;
		}

		const list = group.value;
		const target = event.target;
		if (
			!list ||
			!list.getClientRects().length ||
			!(target instanceof HTMLElement) ||
			target.isContentEditable ||
			target.closest('input, textarea, select, [role="textbox"]')
		) {
			return;
		}

		if (target !== document.body && !list.contains(target)) return;

		event.preventDefault();
		choose(Number(event.key) - 1);
	}

	onMounted(() => window.addEventListener('keydown', onKeydown));
	onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
}
