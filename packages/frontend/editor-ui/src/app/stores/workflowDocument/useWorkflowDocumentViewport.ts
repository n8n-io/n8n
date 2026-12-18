import { ref, readonly } from 'vue';
import { createEventHook } from '@vueuse/core';
import type { Viewport } from '@xyflow/vue';
import { CHANGE_ACTION } from './types';
import type { ChangeAction, ChangeEvent } from './types';

export type ViewportPayload = {
	viewport: Viewport | null;
};

export type ViewportChangeEvent = ChangeEvent<ViewportPayload>;

export function useWorkflowDocumentViewport() {
	const viewport = ref<Viewport | null>(null);

	const onViewportChange = createEventHook<ViewportChangeEvent>();

	function applyViewport(
		newViewport: Viewport | null,
		action: ChangeAction = CHANGE_ACTION.UPDATE,
	) {
		viewport.value = newViewport;
		void onViewportChange.trigger({ action, payload: { viewport: newViewport } });
	}

	function setViewport(newViewport: Viewport | null) {
		applyViewport(newViewport);
	}

	return {
		viewport: readonly(viewport),
		setViewport,
		onViewportChange: onViewportChange.on,
	};
}
