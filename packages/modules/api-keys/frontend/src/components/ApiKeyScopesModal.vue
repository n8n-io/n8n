<script lang="ts" setup>
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { ApiKey } from '@n8n/api-types';
import { N8nDialog, N8nDialogBody, N8nText } from '@n8n/design-system';

const props = defineProps<{
	/** An API key, or a connected app with its name as the label. */
	apiKey: (Pick<ApiKey, 'label'> & { scopes: string[] }) | null;
	open: boolean;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
}>();

const i18n = useI18n();

const title = computed(() =>
	props.apiKey
		? i18n.baseText('settings.api.scopes.modal.title', {
				interpolate: { label: props.apiKey.label },
			})
		: '',
);

const scopes = computed(() => props.apiKey?.scopes ?? []);
</script>

<template>
	<N8nDialog
		:open="open"
		:header="title"
		size="medium"
		data-test-id="api-key-scopes-modal"
		@update:open="emit('update:open', $event)"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText v-if="!scopes.length" size="small" color="text-light">
				{{ i18n.baseText('settings.api.scopes.modal.empty') }}
			</N8nText>
			<ul v-else :class="$style.pills">
				<li v-for="scope in scopes" :key="scope" :class="$style.pill">
					{{ scope }}
				</li>
			</ul>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	max-height: 50vh;
}

.pills {
	list-style: none;
	padding: 0;
	margin: 0;
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
}

.pill {
	background-color: var(--color--background--light-3);
	border: 1px solid var(--color--foreground);
	border-radius: var(--radius);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	color: var(--color--text);
}
</style>
