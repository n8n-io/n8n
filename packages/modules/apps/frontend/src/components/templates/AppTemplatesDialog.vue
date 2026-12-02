<script setup lang="ts">
import type { AppTemplateSummary, InstallAppTemplateDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nDialog, N8nDialogBody, N8nMenuItem, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { installAppTemplate, listAppTemplates } from '../../apps.api';
import {
	APP_DETAIL_VIEW,
	APP_TEMPLATE_CATEGORIES,
	APP_TEMPLATE_CATEGORY_ICONS,
	type AppTemplateCategory,
} from '../../apps.constants';
import AppTemplateCard from './AppTemplateCard.vue';
import AppTemplateDetail from './AppTemplateDetail.vue';

type CategoryFilter = 'all' | AppTemplateCategory;

const props = defineProps<{ projectId: string }>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const rootStore = useRootStore();
const router = useRouter();
const toast = useToast();

const templates = ref<AppTemplateSummary[]>([]);
const loading = ref(false);
const loadFailed = ref(false);
const category = ref<CategoryFilter>('all');
const selected = ref<AppTemplateSummary | null>(null);
const appName = ref('');
const installing = ref(false);

// Only the categories that have a template show in the list.
const categories = computed(() => [
	{ id: 'all' as const, count: templates.value.length },
	...APP_TEMPLATE_CATEGORIES.map((id) => ({
		id,
		count: templates.value.filter((template) => template.category === id).length,
	})).filter(({ count }) => count > 0),
]);

const visibleTemplates = computed(() =>
	category.value === 'all'
		? templates.value
		: templates.value.filter((template) => template.category === category.value),
);

function categoryLabel(id: CategoryFilter) {
	return id === 'all'
		? i18n.baseText('apps.templates.category.all')
		: i18n.baseText(`apps.templates.category.${id}`);
}

function categoryItem({ id, count }: { id: CategoryFilter; count: number }) {
	return {
		id: `app-templates-category-${id}`,
		label: i18n.baseText('apps.templates.category.withCount', {
			interpolate: { name: categoryLabel(id), count },
		}),
		icon: id === 'all' ? ('layout-template' as const) : APP_TEMPLATE_CATEGORY_ICONS[id],
	};
}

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

function selectCategory(id: CategoryFilter) {
	if (installing.value) return;
	category.value = id;
	selected.value = null;
}

function selectTemplate(template: AppTemplateSummary) {
	selected.value = template;
	appName.value = template.name;
}

function back() {
	if (!installing.value) selected.value = null;
}

async function install() {
	const template = selected.value;
	const name = appName.value.trim();
	if (!template || !name || installing.value) return;
	installing.value = true;
	// The template names the app when the user keeps its name.
	const options: InstallAppTemplateDto = name === template.name ? {} : { name };
	try {
		const app = await installAppTemplate(
			rootStore.restApiContext,
			props.projectId,
			template.id,
			options,
		);
		open.value = false;
		await router.push({
			name: APP_DETAIL_VIEW,
			params: { projectId: app.projectId, appId: app.id },
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('apps.templates.install.error'));
	} finally {
		installing.value = false;
	}
}

// A close during an install would leave the user with an app that they never see open.
function onUpdateOpen(value: boolean) {
	if (!value && installing.value) return;
	open.value = value;
}

watch(
	open,
	(isOpen) => {
		if (isOpen) {
			category.value = 'all';
			selected.value = null;
			void load();
		} else {
			latestLoad++;
		}
	},
	{ immediate: true },
);
</script>

<template>
	<N8nDialog
		:open="open"
		size="xlarge"
		:header="i18n.baseText('apps.templates.dialog.title')"
		:aria-description="i18n.baseText('apps.templates.dialog.description')"
		:show-close-button="!installing"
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
			<div v-else :class="$style.layout">
				<nav
					:class="$style.categories"
					:aria-label="i18n.baseText('apps.templates.categories.label')"
				>
					<N8nMenuItem
						v-for="item in categories"
						:key="item.id"
						:item="categoryItem(item)"
						:active="category === item.id"
						@click="selectCategory(item.id)"
					/>
				</nav>
				<AppTemplateDetail
					v-if="selected"
					v-model:name="appName"
					:template="selected"
					:installing="installing"
					@back="back"
					@install="install"
				/>
				<div v-else :class="$style.grid" data-test-id="app-templates-grid">
					<AppTemplateCard
						v-for="template in visibleTemplates"
						:key="template.id"
						:template="template"
						@select="selectTemplate(template)"
					/>
				</div>
			</div>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.layout {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(0, 3fr);
	gap: var(--spacing--md);
	align-items: start;
}

.categories {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.grid {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: var(--spacing--xs);
}
</style>
