<script setup lang="ts">
import { JSONUIProvider, Renderer } from '@json-render/vue';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useToast } from '@n8n/composables/useToast';
import { N8nCodeBlock, N8nLoading2 } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, inject } from 'vue';

import {
	GEN_UI_RESOURCE_TYPES,
	GEN_UI_SEND_MESSAGE_KEY,
	type GenUiOpenResourceParams,
	type GenUiResourceType,
} from './genUiCatalog';
import { genUiRegistry } from './genUiRegistry';
import { compileGenUiSpec } from './specCompiler';

const props = withDefaults(
	defineProps<{
		source: string;
		streaming?: boolean;
		onSendMessage?: (text: string) => void;
		onOpenResource?: (params: GenUiOpenResourceParams) => void;
	}>(),
	{
		streaming: false,
		onSendMessage: undefined,
		onOpenResource: undefined,
	},
);

const injectedSendMessage = inject(GEN_UI_SEND_MESSAGE_KEY, undefined);
const clipboard = useClipboard();
const toast = useToast();
const i18n = useI18n();

const compiled = computed(() => compileGenUiSpec(props.source, props.streaming));

function isResourceType(value: unknown): value is GenUiResourceType {
	return GEN_UI_RESOURCE_TYPES.some((type) => type === value);
}

const actionHandlers = computed(() => ({
	sendMessage: (params: Record<string, unknown>) => {
		const text = typeof params.text === 'string' ? params.text.trim() : '';
		if (!text) return;

		const handler = props.onSendMessage ?? injectedSendMessage;
		handler?.(text);
	},
	openResource: (params: Record<string, unknown>) => {
		if (!isResourceType(params.resourceType)) return;
		if (typeof params.resourceId !== 'string' || !params.resourceId.trim()) return;

		props.onOpenResource?.({
			resourceType: params.resourceType,
			resourceId: params.resourceId.trim(),
			projectId: typeof params.projectId === 'string' ? params.projectId : undefined,
		});
	},
	copyText: async (params: Record<string, unknown>) => {
		const text = typeof params.text === 'string' ? params.text : '';
		if (!text) return;

		await clipboard.copy(text);
		toast.showMessage({
			title: i18n.baseText('generic.copiedToClipboard'),
			type: 'success',
		});
	},
}));
</script>

<template>
	<div :class="$style.root" data-test-id="gen-ui-block">
		<JSONUIProvider
			v-if="compiled.status === 'ready' && compiled.spec"
			:registry="genUiRegistry"
			:initial-state="compiled.spec.state"
			:handlers="actionHandlers"
		>
			<Renderer :spec="compiled.spec" :registry="genUiRegistry" :loading="streaming" />
		</JSONUIProvider>

		<div
			v-else-if="compiled.status === 'streaming'"
			:class="$style.skeleton"
			data-test-id="gen-ui-loading"
		>
			<N8nLoading2 :rows="3" variant="p" animated />
		</div>

		<N8nCodeBlock v-else :code="source" language="json" />
	</div>
</template>

<style lang="scss" module>
.root {
	margin-block: var(--spacing--xs);
}

.skeleton {
	padding: var(--spacing--md);
	background-color: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--md);
}
</style>
