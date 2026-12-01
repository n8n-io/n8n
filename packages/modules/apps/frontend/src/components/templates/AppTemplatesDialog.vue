<script setup lang="ts">
import type { AppTemplateSummary } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nBadge,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { installAppTemplate, listAppTemplates } from '../../apps.api';
import { APP_DETAIL_VIEW } from '../../apps.constants';

const props = defineProps<{ projectId: string }>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const rootStore = useRootStore();
const router = useRouter();
const toast = useToast();

const templates = ref<AppTemplateSummary[]>([]);
const loading = ref(false);
const loadFailed = ref(false);
const installingId = ref<string | null>(null);

// An answer that arrives after the dialog closed or the project changed must not show.
let latestLoad = 0;

async function load() {
	const load = ++latestLoad;
	loading.value = true;
	loadFailed.value = false;
	try {
		const { data } = await listAppTemplates(rootStore.restApiContext, props.projectId);
		if (load === latestLoad) templates.value = data;
	} catch (error) {
		if (load !== latestLoad) return;
		loadFailed.value = true;
		toast.showError(error, i18n.baseText('apps.templates.list.error'));
	} finally {
		if (load === latestLoad) loading.value = false;
	}
}

async function install(template: AppTemplateSummary) {
	if (installingId.value) return;
	installingId.value = template.id;
	try {
		const app = await installAppTemplate(rootStore.restApiContext, props.projectId, template.id);
		open.value = false;
		await router.push({
			name: APP_DETAIL_VIEW,
			params: { projectId: app.projectId, appId: app.id },
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.templates.install.error'));
	} finally {
		installingId.value = null;
	}
}

// A close during an install would leave the user with an app that they never see open.
function onUpdateOpen(value: boolean) {
	if (!value && installingId.value) return;
	open.value = value;
}

function includesLabel({ includes }: AppTemplateSummary) {
	return i18n.baseText('apps.templates.includes', {
		interpolate: {
			dataTables: i18n.baseText('apps.templates.includes.dataTables', {
				interpolate: { count: includes.dataTables },
				adjustToNumber: includes.dataTables,
			}),
			workflows: i18n.baseText('apps.templates.includes.workflows', {
				interpolate: { count: includes.workflows },
				adjustToNumber: includes.workflows,
			}),
		},
	});
}

watch(
	open,
	(isOpen) => {
		if (isOpen) void load();
		else latestLoad++;
	},
	{ immediate: true },
);
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:header="i18n.baseText('apps.templates.dialog.title')"
		:aria-description="i18n.baseText('apps.templates.dialog.description')"
		:show-close-button="installingId === null"
		data-test-id="app-templates-dialog"
		@update:open="onUpdateOpen"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText color="text-base">
				{{ i18n.baseText('apps.templates.dialog.description') }}
			</N8nText>
			<N8nSpinner v-if="loading" data-test-id="app-templates-loading" />
			<N8nText v-else-if="loadFailed" color="text-light" data-test-id="app-templates-error">
				{{ i18n.baseText('apps.templates.list.error') }}
			</N8nText>
			<N8nText
				v-else-if="templates.length === 0"
				color="text-light"
				data-test-id="app-templates-empty"
			>
				{{ i18n.baseText('apps.templates.empty') }}
			</N8nText>
			<ul v-else :class="$style.list">
				<li
					v-for="template in templates"
					:key="template.id"
					:class="$style.item"
					:data-test-id="`app-template-${template.id}`"
				>
					<div :class="$style.details">
						<div :class="$style.title">
							<N8nText tag="h3" size="large" bold>{{ template.name }}</N8nText>
							<N8nBadge variant="subtle">
								{{ i18n.baseText(`apps.templates.category.${template.category}`) }}
							</N8nBadge>
						</div>
						<N8nText color="text-base">{{ template.description }}</N8nText>
						<N8nText size="small" color="text-light">{{ includesLabel(template) }}</N8nText>
					</div>
					<N8nButton
						variant="solid"
						:label="i18n.baseText('apps.templates.use')"
						:loading="installingId === template.id"
						:disabled="installingId !== null"
						:data-test-id="`app-template-use-${template.id}`"
						@click="install(template)"
					/>
				</li>
			</ul>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.item {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--sm);
}

.details {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
