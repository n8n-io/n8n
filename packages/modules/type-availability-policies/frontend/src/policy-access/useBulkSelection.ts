import type { PolicyAction } from '@n8n/api-types';
import { ref } from 'vue';

export type SelectedType = { name: string; label: string };

/**
 * The selection of a table and the bulk change of its rows. `changeMany` returns `true` when the
 * save went through. One selection for each use of the composable, so a selection stays in its tab.
 */
export function useBulkSelection(
	changeMany: (selected: readonly SelectedType[], access: PolicyAction) => Promise<boolean>,
) {
	const selection = ref<string[]>([]);
	const bulkBusy = ref(false);

	/** Runs a bulk change of the selected rows and takes the saved ones out of the selection. */
	async function bulkChange(
		selected: readonly SelectedType[],
		access: PolicyAction,
	): Promise<void> {
		bulkBusy.value = true;
		try {
			// When nothing saved, the selection stays so the admin can try again.
			if (!(await changeMany(selected, access))) return;
			// Rows that the admin picked while the save ran stay selected.
			const saved = new Set(selected.map(({ name }) => name));
			selection.value = selection.value.filter((name) => !saved.has(name));
		} finally {
			bulkBusy.value = false;
		}
	}

	return { selection, bulkBusy, bulkChange };
}
