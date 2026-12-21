import { nextTick, ref, watch } from 'vue';
import { storeToRefs, useVueFlowStore } from '@xyflow/vue';

// Vue-flow's transform pane has no public API; the class name is part of its
// DOM contract. Overlays teleported here inherit the same pan/zoom transforms
// applied to nodes.
const TRANSFORM_PANE_SELECTOR = '.vue-flow__viewport';

export function useVueFlowTransformPaneTeleport() {
	const { vueFlowRef } = storeToRefs(useVueFlowStore());
	const teleportTarget = ref<HTMLElement | null>(null);

	watch(
		vueFlowRef,
		() => {
			void nextTick(() => {
				const el = vueFlowRef.value?.querySelector(TRANSFORM_PANE_SELECTOR);
				teleportTarget.value = el instanceof HTMLElement ? el : null;
			});
		},
		{ immediate: true },
	);

	return { teleportTarget };
}
