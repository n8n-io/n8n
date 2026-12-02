<script setup lang="ts">
import { appNameSchema, type AppTemplateSummary } from '@n8n/api-types';
import { N8nButton, N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const NAME_MAX_LENGTH = appNameSchema.maxLength ?? 128;

defineProps<{
	template: AppTemplateSummary;
	/** True while the install runs. */
	installing: boolean;
}>();

const emit = defineEmits<{ back: []; install: [] }>();

/** The name of the app. The parent owns it and starts it with the name of the template. */
const name = defineModel<string>('name', { required: true });

const i18n = useI18n();
</script>

<template>
	<div :class="$style.detail" :data-test-id="`app-template-detail-${template.id}`">
		<div>
			<N8nButton
				variant="ghost"
				size="small"
				icon="arrow-left"
				:label="i18n.baseText('apps.templates.detail.back')"
				:disabled="installing"
				data-test-id="app-template-back"
				@click="emit('back')"
			/>
		</div>
		<div :class="$style.heading">
			<N8nText tag="h3" size="xlarge" bold>{{ template.name }}</N8nText>
			<N8nText color="text-base">{{ template.description }}</N8nText>
		</div>
		<div :class="$style.creates">
			<N8nText bold>{{ i18n.baseText('apps.templates.detail.creates') }}</N8nText>
			<div>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('apps.templates.detail.dataTables') }}
				</N8nText>
				<ul :class="$style.names" data-test-id="app-template-data-tables">
					<li v-for="item in template.dataTableNames" :key="item">
						<N8nText>{{ item }}</N8nText>
					</li>
				</ul>
			</div>
			<div>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('apps.templates.detail.workflows') }}
				</N8nText>
				<ul :class="$style.names" data-test-id="app-template-workflows">
					<li v-for="item in template.workflowNames" :key="item">
						<N8nText>{{ item }}</N8nText>
					</li>
				</ul>
			</div>
		</div>
		<N8nInputLabel
			:label="i18n.baseText('apps.templates.detail.name')"
			input-name="app-template-name"
			size="small"
			color="text-dark"
		>
			<N8nInput
				id="app-template-name"
				v-model="name"
				:maxlength="NAME_MAX_LENGTH"
				:disabled="installing"
				data-test-id="app-template-name"
			/>
		</N8nInputLabel>
		<div :class="$style.actions">
			<N8nButton
				variant="solid"
				:label="i18n.baseText('apps.templates.use')"
				:loading="installing"
				:disabled="!name.trim()"
				:data-test-id="`app-template-use-${template.id}`"
				@click="emit('install')"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
.detail {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.heading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.creates {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--sm);
}

.names {
	margin: 0;
	padding: 0 0 0 var(--spacing--md);
}

.actions {
	display: flex;
	justify-content: flex-end;
}
</style>
