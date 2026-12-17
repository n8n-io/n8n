import type { Ref } from 'vue';
import { nextTick, ref } from 'vue';
import { onClickOutside } from '@vueuse/core';
import type ResourceLocatorDropdown from '../components/ResourceLocator/ResourceLocatorDropdown.vue';
import type ResourceLocatorListToggle from '../components/ResourceLocator/ResourceLocatorListToggle.vue';

/**
 * Open/close state for a resource-locator–style list dropdown. Shared by the
 * workflow and agent selector inputs (the logic is not specific to either).
 */
export function useResourceLocatorDropdown(
	isListMode: Ref<boolean>,
	dropdownRef: Ref<InstanceType<typeof ResourceLocatorDropdown> | undefined>,
	toggleRef: Ref<InstanceType<typeof ResourceLocatorListToggle> | undefined>,
) {
	const isDropdownVisible = ref(false);
	const resourceDropdownHiding = ref(false);

	onClickOutside(
		() => dropdownRef.value?.$el,
		(event) => {
			if (
				event.target instanceof HTMLElement &&
				dropdownRef.value?.isWithinDropdown(event.target)
			) {
				return;
			}
			isDropdownVisible.value = false;
		},
		{ ignore: [toggleRef] },
	);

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
