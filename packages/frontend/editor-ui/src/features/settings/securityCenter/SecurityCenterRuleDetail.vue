<script lang="ts" setup>
import type { SecurityCenterAffectedWorkflow, SecurityCenterRuleDetail } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nInput,
	N8nLink,
	N8nLoading2,
	N8nSettingsLayout,
	N8nSelect2,
	N8nSettingsPageHeader,
	N8nText,
	type SelectValue,
} from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader } from '@n8n/design-system/legacy';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import * as securityCenterApi from '@n8n/rest-api-client/api/security-center';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import { useAsyncState, useDebounceFn } from '@vueuse/core';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import TimeAgo from '@/app/components/TimeAgo.vue';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import EmptyTab from '@/features/shared/reports/components/EmptyTab.vue';
import HowToFixPanel from '@/features/shared/reports/components/HowToFixPanel.vue';
import {
	SORT_OPTIONS,
	sortOptionFor,
	sortWorkflows,
} from '@/features/settings/migrationReport/workflowSort';
import SeverityTag from '@/features/settings/securityCenter/components/SeverityTag.vue';
import { SECURITY_DOCUMENTATION_URL } from '@/features/settings/securityCenter/constants';
import FixSecurityRuleModal from '@/features/settings/securityCenter/FixSecurityRuleModal.vue';
import { useSecurityRuleFix } from '@/features/settings/securityCenter/composables/useSecurityRuleFix';
import { STATE_LABEL_KEYS } from '@/features/settings/securityCenter/securityCenterLabels';
import { useBannersStore } from '@/features/shared/banners/banners.store';

const props = defineProps<{ ruleId: string }>();

const i18n = useI18n();
const router = useRouter();
const rootStore = useRootStore();
const rbacStore = useRBACStore();
const settingsStore = useSettingsStore();
const bannersStore = useBannersStore();
const toast = useToast();

useDocumentTitle().set(i18n.baseText('settings.securityCenter'));

type AffectedWorkflow = SecurityCenterAffectedWorkflow;

const {
	state: detail,
	isLoading,
	error: loadError,
	execute: reload,
} = useAsyncState<SecurityCenterRuleDetail | undefined>(
	async () => await securityCenterApi.getSecurityRule(rootStore.restApiContext, props.ruleId),
	undefined,
	{
		// Keep the rows on screen while the view reloads after a fix.
		resetOnExecute: false,
		// Without a rule on screen, the page shows the error with a retry instead.
		onError: (error) => {
			if (detail.value) {
				toast.showError(error, i18n.baseText('settings.securityCenter.detail.loadError'));
			}
		},
	},
);

// An instance rule checks the instance, so the page lists no workflows for it.
const isInstanceRule = computed(() => detail.value?.scope === 'instance');

const hasWorkflows = computed(() => (detail.value?.affectedWorkflows.length ?? 0) > 0);

const canFix = computed(
	() => Boolean(detail.value?.fix) && rbacStore.hasScope('securityCenter:manage'),
);

// HowToFixPanel lists recommendations, so the fix shows as the one recommendation.
const fixRecommendations = computed(() =>
	detail.value?.fix
		? [
				{
					action: i18n.baseText('settings.securityCenter.detail.fix'),
					description: detail.value.fix.description,
				},
			]
		: [],
);

const { fixDialog, isFixing, openFixDialog, closeFixDialog, runFix } = useSecurityRuleFix({
	ruleId: () => props.ruleId,
	onFixed: async () => await reload(),
});

const tableHeaders = computed<Array<TableHeader<AffectedWorkflow>>>(() => [
	{ title: i18n.baseText('settings.securityCenter.detail.table.name'), key: 'name', width: 240 },
	{
		title: i18n.baseText('settings.securityCenter.detail.table.project'),
		key: 'homeProjectName',
		width: 180,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.securityCenter.detail.table.published'),
		key: 'active',
		width: 120,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.securityCenter.detail.table.executions'),
		key: 'numberOfExecutions',
		width: 120,
	},
	{
		title: i18n.baseText('settings.securityCenter.detail.table.lastExecution'),
		key: 'lastExecutedAt',
		width: 160,
	},
	{
		title: i18n.baseText('settings.securityCenter.detail.table.lastUpdated'),
		key: 'lastUpdatedAt',
		width: 160,
	},
]);

const sortBy = ref([{ id: 'numberOfExecutions', desc: true }]);
const page = ref(0);
const itemsPerPage = ref(25);

// The same sort options as the migration report. A column header can also sort the table.
const sortOptions = computed(() =>
	SORT_OPTIONS.map((option) => ({ value: option.value, label: i18n.baseText(option.labelKey) })),
);

const sortOption = computed(() => sortOptionFor(sortBy.value));

function onSortChange(value: SelectValue | undefined) {
	const option = SORT_OPTIONS.find((candidate) => candidate.value === value);
	if (option) sortBy.value = [{ id: option.id, desc: option.desc }];
}

// The input updates at once. The table filters on the debounced value, as in the migration report.
const searchInput = ref('');
const searchQuery = ref('');

const debouncedSearch = useDebounceFn((value: string) => {
	searchQuery.value = value;
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

function onSearchInput(value: string) {
	searchInput.value = value;
	void debouncedSearch(value);
}

const filteredWorkflows = computed(() => {
	const search = searchQuery.value.trim().toLowerCase();
	const workflows = detail.value?.affectedWorkflows ?? [];
	return search
		? workflows.filter((workflow) => workflow.name.toLowerCase().includes(search))
		: workflows;
});

// The rows have no owner, so the unassigned label is never shown.
const sortedWorkflows = computed(() => sortWorkflows(filteredWorkflows.value, sortBy.value, ''));

// Before the first response the table shows its loading rows. After it, an empty list shows a message.
const showTable = computed(() =>
	detail.value ? filteredWorkflows.value.length > 0 : isLoading.value && !loadError.value,
);

const canRescan = computed(() => rbacStore.hasScope('securityCenter:manage'));
const isRescanning = ref(false);

async function retry() {
	await reload();
}

// The page shows the stored result. Only a rescan gives a rule without one a new chance.
async function rescan() {
	isRescanning.value = true;
	try {
		await securityCenterApi.refreshSecurityRules(rootStore.restApiContext);
		// A rule can get a decision in the rescan, which can show or hide a banner.
		await settingsStore.getModuleSettings();
		bannersStore.loadSecurityRuleBanners();
		await reload();
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.securityCenter.loadError'));
	} finally {
		isRescanning.value = false;
	}
}

const pagedWorkflows = computed(() =>
	sortedWorkflows.value.slice(
		page.value * itemsPerPage.value,
		(page.value + 1) * itemsPerPage.value,
	),
);

watch([sortBy, searchQuery], () => {
	page.value = 0;
});

// A fix can empty the list, so the page moves back to the last one with rows.
watch(
	() => sortedWorkflows.value.length,
	(length) => {
		const lastPage = Math.max(0, Math.ceil(length / itemsPerPage.value) - 1);
		if (page.value > lastPage) page.value = lastPage;
	},
);

function workflowUrl(workflow: AffectedWorkflow): string {
	return router.resolve({ name: VIEWS.WORKFLOW, params: { workflowId: workflow.id } }).href;
}
</script>

<template>
	<N8nSettingsLayout
		full-width
		show-back
		:back-label="i18n.baseText('generic.back')"
		@back="router.push({ name: VIEWS.SECURITY_CENTER })"
	>
		<header v-if="!detail && isLoading && !loadError" :class="$style.pageHeader">
			<N8nLoading2 variant="h1" />
			<N8nLoading2 variant="p" :rows="2" />
		</header>
		<template v-else-if="detail">
			<N8nSettingsPageHeader
				:title="detail.title"
				:description="detail.description"
				:show-docs-link="Boolean(detail.documentationUrl)"
				:docs-url="detail.documentationUrl"
				:docs-label="i18n.baseText('settings.securityCenter.documentation')"
				docs-leading-text=""
			>
				<template #titleTrailing>
					<SeverityTag :severity="detail.severity" />
					<N8nBadge data-test-id="security-rule-state">
						{{ i18n.baseText(STATE_LABEL_KEYS[detail.state]) }}
					</N8nBadge>
				</template>
			</N8nSettingsPageHeader>

			<N8nCallout
				v-if="detail.state === 'keptByOverride'"
				theme="info"
				:class="$style.howToFix"
				data-test-id="security-rule-kept-by-nodes-include"
			>
				{{ i18n.baseText('settings.securityCenter.detail.keptByOverride') }}
			</N8nCallout>

			<HowToFixPanel
				v-if="detail.fix"
				:class="$style.howToFix"
				:recommendations="fixRecommendations"
				:documentation-url="detail.documentationUrl ?? SECURITY_DOCUMENTATION_URL"
				:migratable="false"
			/>

			<div v-if="hasWorkflows || canFix" :class="$style.toolbar">
				<!-- The input passes its attributes to the inner field, so the width goes on a wrapper. -->
				<div v-if="hasWorkflows" :class="$style.search">
					<N8nInput
						:model-value="searchInput"
						:placeholder="i18n.baseText('settings.securityCenter.detail.search.placeholder')"
						size="small"
						clearable
						data-test-id="security-rule-search"
						@update:model-value="onSearchInput"
					>
						<template #prefix>
							<N8nIcon icon="search" />
						</template>
					</N8nInput>
				</div>
				<N8nSelect2
					v-if="hasWorkflows"
					:model-value="sortOption"
					:items="sortOptions"
					size="small"
					:placeholder="i18n.baseText('settings.securityCenter.detail.sort.placeholder')"
					:class="$style.sort"
					data-test-id="security-rule-sort"
					@update:model-value="onSortChange"
				/>
				<N8nButton
					v-if="canFix"
					size="small"
					:label="i18n.baseText('settings.securityCenter.detail.fix')"
					:loading="isFixing"
					:disabled="isFixing || isLoading"
					data-test-id="security-rule-fix-button"
					@click="
						openFixDialog(detail.affectedWorkflows, detail.fix?.unpublishesWorkflows ?? false)
					"
				/>
			</div>
		</template>

		<EmptyTab v-if="!detail && loadError && !isLoading" data-test-id="security-rule-load-failed">
			<template #title>
				{{ i18n.baseText('settings.securityCenter.detail.loadFailed.title') }}
			</template>
			<template #description>
				{{ i18n.baseText('settings.securityCenter.detail.loadFailed.description') }}
			</template>
			<N8nButton
				variant="outline"
				:label="i18n.baseText('settings.securityCenter.detail.retry')"
				data-test-id="security-rule-retry"
				@click="retry"
			/>
		</EmptyTab>
		<EmptyTab v-else-if="detail?.scanFailed" data-test-id="security-rule-scan-failed">
			<template #title>
				{{ i18n.baseText('settings.securityCenter.detail.scanFailed.title') }}
			</template>
			<template #description>
				{{ i18n.baseText('settings.securityCenter.detail.scanFailed.description') }}
			</template>
			<N8nButton
				v-if="canRescan"
				variant="outline"
				:label="i18n.baseText('settings.securityCenter.detail.retry')"
				:loading="isRescanning || isLoading"
				data-test-id="security-rule-retry"
				@click="rescan"
			/>
		</EmptyTab>
		<EmptyTab
			v-else-if="detail && !isInstanceRule && !hasWorkflows"
			data-test-id="security-rule-no-workflows"
		>
			<template #title>
				{{ i18n.baseText('settings.securityCenter.detail.empty.title') }}
			</template>
			<template #description>
				{{ i18n.baseText('settings.securityCenter.detail.empty.description') }}
			</template>
		</EmptyTab>
		<EmptyTab
			v-else-if="detail && !isInstanceRule && !showTable"
			data-test-id="security-rule-no-search-results"
		>
			<template #title>
				{{ i18n.baseText('settings.securityCenter.detail.noResults.title') }}
			</template>
			<template #description>
				{{ i18n.baseText('settings.securityCenter.detail.noResults.description') }}
			</template>
		</EmptyTab>
		<N8nDataTableServer
			v-else-if="showTable"
			v-model:sort-by="sortBy"
			v-model:page="page"
			v-model:items-per-page="itemsPerPage"
			:items="pagedWorkflows"
			:items-length="sortedWorkflows.length"
			:headers="tableHeaders"
			:loading="isLoading"
			data-test-id="security-rule-workflows"
		>
			<template #[`item.name`]="{ item }">
				<N8nLink
					theme="text"
					:to="workflowUrl(item)"
					new-window
					:title="item.name"
					:class="$style.truncate"
					data-test-id="security-rule-workflow-link"
				>
					{{ item.name }}
				</N8nLink>
			</template>
			<template #[`item.homeProjectName`]="{ item }">
				<N8nText :class="$style.truncate" :title="item.homeProjectName">
					{{
						item.homeProjectName ?? i18n.baseText('settings.securityCenter.detail.table.noProject')
					}}
				</N8nText>
			</template>
			<template #[`item.active`]="{ item }">
				<N8nText data-test-id="security-rule-workflow-published">
					{{
						i18n.baseText(
							item.active
								? 'settings.securityCenter.detail.table.yes'
								: 'settings.securityCenter.detail.table.no',
						)
					}}
				</N8nText>
			</template>
			<template #[`item.numberOfExecutions`]="{ item }">
				<N8nText>{{ item.numberOfExecutions.toLocaleString(rootStore.defaultLocale) }}</N8nText>
			</template>
			<template #[`item.lastExecutedAt`]="{ item }">
				<N8nText v-if="item.lastExecutedAt"><TimeAgo :date="item.lastExecutedAt" /></N8nText>
				<N8nText v-else color="text-light">
					{{ i18n.baseText('settings.securityCenter.detail.table.never') }}
				</N8nText>
			</template>
			<template #[`item.lastUpdatedAt`]="{ item }">
				<N8nText><TimeAgo :date="item.lastUpdatedAt" /></N8nText>
			</template>
		</N8nDataTableServer>

		<FixSecurityRuleModal
			v-if="fixDialog && detail?.fix"
			:workflows="fixDialog.workflows"
			:unpublishes-workflows="fixDialog.unpublishesWorkflows"
			:fix-description="detail.fix.description"
			@confirm="runFix"
			@close="closeFixDialog"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.pageHeader {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin-bottom: var(--spacing--md);
}

.howToFix {
	margin-bottom: var(--spacing--md);
}

/* Search, sort and Fix stay on one line. */
.toolbar {
	display: flex;
	gap: var(--spacing--4xs);
	align-items: center;
	justify-content: flex-end;
	margin-bottom: var(--spacing--md);
}

.search {
	flex: 0 1 20rem;
	min-width: 0;
}

.sort {
	flex-shrink: 0;
	width: 196px;
}

.truncate {
	display: block;
	@include utils.utils-ellipsis;
}
</style>
