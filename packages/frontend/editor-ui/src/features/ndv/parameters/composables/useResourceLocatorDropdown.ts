import type { Ref } from 'vue';
import { nextTick, ref } from 'vue';

/**
 * Open/close state for a resource-locator–style list dropdown. Shared by the
 * workflow and agent selector inputs (the logic is not specific to either).
 */
export function useResourceLocatorDropdown(
	isListMode: Ref<boolean>,
	inputRef: Ref<HTMLInputElement | undefined>,
) {
	const isDropdownVisible = ref(false);
	const resourceDropdownHiding = ref(false);

	function showDropdown() {
		if (!isListMode.value || resourceDropdownHiding.value) {
			return;
		}

		isDropdownVisible.value = true;
	}

	function hideDropdown() {
		isDropdownVisible.value = false;

		resourceDropdownHiding.value = true;
		void nextTick(() => {
			inputRef.value?.blur?.();
			resourceDropdownHiding.value = false;
		});
	}

	function toggleDropdown(beforeOpen: () => void) {
		if (isDropdownVisible.value) {
			hideDropdown();
			return;
		}

		beforeOpen();
		showDropdown();
	}

	/**
	 * Opens the list on Enter, Space or ArrowDown in the input. Keys from the toggle button are
	 * ignored: its click already opens the list, and handling them here would close it again.
	 */
	function openFromKeyboard(e: KeyboardEvent, isReadOnly: boolean, beforeOpen: () => void) {
		if (!isListMode.value || isDropdownVisible.value || isReadOnly) return;
		if (!(e.target instanceof HTMLInputElement)) return;
		if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return;

		e.preventDefault();
		beforeOpen();
		showDropdown();
	}

	return {
		isDropdownVisible,
		showDropdown,
		hideDropdown,
		toggleDropdown,
		openFromKeyboard,
	};
}
