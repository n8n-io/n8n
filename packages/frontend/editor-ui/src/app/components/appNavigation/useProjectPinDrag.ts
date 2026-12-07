import { readonly, ref } from 'vue';
import type { AppNavProject } from './useAppNavigation';

/** The drag data type of a project row, so the rail accepts no other drop. */
export const PROJECT_DRAG_TYPE = 'application/x-n8n-project';

type DraggedProject = Pick<AppNavProject, 'id' | 'label' | 'icon'>;

// One drag at a time in the whole app, shared by the Projects list and the rail.
const draggedProject = ref<DraggedProject | null>(null);

function endDrag() {
	draggedProject.value = null;
}

/**
 * A project row of the Projects panel can be dragged to the rail to pin it there. The list
 * starts the drag, and the rail reads it to show where the project lands.
 */
export function useProjectPinDrag() {
	function startDrag(event: DragEvent, project: DraggedProject) {
		if (!event.dataTransfer) return;
		event.dataTransfer.setData(PROJECT_DRAG_TYPE, project.id);
		event.dataTransfer.setData('text/plain', project.label);
		event.dataTransfer.effectAllowed = 'link';
		draggedProject.value = project;
		// A floating panel can close during the drag and take the dragged row with it, so the
		// row's own dragend may never come.
		document.addEventListener('dragend', endDrag, { once: true });
		document.addEventListener('drop', endDrag, { once: true });
	}

	/** The project id of a drop, or `null` for a drop of anything else */
	function projectIdOf(event: DragEvent): string | null {
		if (!event.dataTransfer?.types.includes(PROJECT_DRAG_TYPE)) return null;
		return event.dataTransfer.getData(PROJECT_DRAG_TYPE) || draggedProject.value?.id || null;
	}

	return {
		draggedProject: readonly(draggedProject),
		startDrag,
		endDrag,
		projectIdOf,
	};
}
