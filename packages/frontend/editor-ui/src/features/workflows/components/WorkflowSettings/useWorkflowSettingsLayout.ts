import { useElementSize } from '@vueuse/core';
import { computed, type ComputedRef, type Ref } from 'vue';
import type { SettingsRowLayout } from '@n8n/design-system';

export type WorkflowSettingsRowLayout = Extract<SettingsRowLayout, 'horizontal' | 'vertical'>;

export type WorkflowSettingsLayout = {
	rowLayout: ComputedRef<WorkflowSettingsRowLayout>;
};

/** At this container width or less, each row puts its control below its title. Same as `$breakpoint-2xs`. */
export const NARROW_LAYOUT_MAX_WIDTH = 600;

export function useWorkflowSettingsLayout(
	container: Ref<HTMLElement | null | undefined>,
): WorkflowSettingsLayout {
	const { width } = useElementSize(container);

	// A width of 0 means that the container has no measured size yet.
	const rowLayout = computed<WorkflowSettingsRowLayout>(() =>
		width.value > 0 && width.value <= NARROW_LAYOUT_MAX_WIDTH ? 'vertical' : 'horizontal',
	);

	return { rowLayout };
}
