import {
	APP_INSPECTOR_MESSAGE_SOURCE,
	appInspectorEventSchema,
	type AppPreviewElement,
} from '@n8n/api-types';
import { useEventListener } from '@vueuse/core';
import { ref, watch, type Ref } from 'vue';

/** The inspector runs in the app frame. Only accept a pick while the user is selecting. */
export function useAppPreviewInspector(options: {
	frame: Readonly<Ref<HTMLIFrameElement | null>>;
	origin: () => string | undefined;
	elementSelected: () => boolean | undefined;
	onSelect: (element: AppPreviewElement) => void;
}) {
	const inspecting = ref(false);

	function post(type: 'inspect:enable' | 'inspect:disable' | 'inspect:clear') {
		const origin = options.origin();
		if (!origin) return;
		// A sandbox with an opaque origin cannot receive messages addressed to 'null'.
		options.frame.value?.contentWindow?.postMessage(
			{ source: APP_INSPECTOR_MESSAGE_SOURCE, type },
			origin === 'null' ? '*' : origin,
		);
	}

	function setInspecting(value: boolean) {
		inspecting.value = value;
		post(value ? 'inspect:enable' : 'inspect:disable');
	}

	useEventListener(window, 'message', (event: MessageEvent<unknown>) => {
		if (!inspecting.value || event.origin !== options.origin()) return;
		if (!event.source || event.source !== options.frame.value?.contentWindow) return;
		const parsed = appInspectorEventSchema.safeParse(event.data);
		if (!parsed.success) return;
		inspecting.value = false;
		if (parsed.data.type === 'inspect:selected') options.onSelect(parsed.data.element);
	});
	useEventListener(window, 'keydown', (event) => {
		if (event.key === 'Escape' && inspecting.value) setInspecting(false);
	});
	watch(options.elementSelected, (selected, wasSelected) => {
		if (wasSelected && !selected) post('inspect:clear');
	});

	return { inspecting, setInspecting };
}
