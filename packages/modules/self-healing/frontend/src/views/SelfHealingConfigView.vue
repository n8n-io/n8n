<script setup lang="ts">
import type { SaveSelfHealingConfigurationDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nAvatar,
	N8nCombobox,
	N8nIcon,
	N8nIconButton,
	N8nSegmentControl,
	N8nText,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nSwitch,
	type ComboboxItem,
	type ComboboxValue,
	type SegmentOption,
} from '@n8n/design-system';
import { N8nLoading, useMessage } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	PERSONAL_SELF_HEALING_VIEW,
	SELF_HEALING_CONFIG_QUERY,
} from '@n8n/frontend-constants/self-healing';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { computed, onMounted, ref, toRaw, watch } from 'vue';
import {
	onBeforeRouteLeave,
	onBeforeRouteUpdate,
	useRoute,
	useRouter,
	type LocationQuery,
} from 'vue-router';

import ProjectMembersIcon from '../components/ProjectMembersIcon.vue';
import SelfHealingAssistantNotice from '../components/SelfHealingAssistantNotice.vue';
import SubWorkflowPill from '../components/SubWorkflowPill.vue';
import { useSubWorkflowScope, type SubWorkflowCoverage } from '../composables/useSubWorkflowScope';
import { useSelfHealingStore } from '../self-healing.store';

const PROJECT_MEMBERS_OPTION = '__project-members__';

const props = defineProps<{ projectId: string; configurationId: string }>();
const store = useSelfHealingStore();
const users = useUsersStore();
const settingsStore = useSettingsStore();
const i18n = useI18n();
const toast = useToast();
const message = useMessage();
const router = useRouter();
const route = useRoute();

const pageRef = ref<HTMLElement | null>(null);
// With the proxy, the Assistant spends n8n credits. Without it, it calls the instance's own AI provider.
const costNote = computed(() =>
	i18n.baseText(
		settingsStore.moduleSettings['instance-ai']?.proxyEnabled
			? 'selfHealing.config.costCredits'
			: 'selfHealing.config.costProvider',
	),
);
const loading = ref(true);
const saving = ref(false);
const loadError = ref(false);
const savedForm = ref<SaveSelfHealingConfigurationDto>();
const form = ref<SaveSelfHealingConfigurationDto>({
	scope: 'all',
	workflowIds: [],
	reviewerIds: [],
	includeAllProjectMembers: false,
	includeSubWorkflows: true,
	enabled: true,
});

const isNew = computed(() => props.configurationId === 'new');
const isPersonalTab = computed(() => route.name === PERSONAL_SELF_HEALING_CONFIGURATION_VIEW);
const choices = computed(() => store.options[props.projectId]);
const otherConfigurations = computed(() =>
	(store.configurations[props.projectId] ?? []).filter(
		({ id }) => String(id) !== props.configurationId,
	),
);
const hasAllWorkflowsConfiguration = computed(() =>
	otherConfigurations.value.some(({ scope }) => scope === 'all'),
);
const reservedWorkflows = computed(
	() => new Set(otherConfigurations.value.flatMap(({ workflowIds }) => workflowIds)),
);

const scopeOptions = computed<Array<SegmentOption<'all' | 'selected'>>>(() => [
	{
		value: 'all',
		label: i18n.baseText('selfHealing.config.allScope'),
		disabled: hasAllWorkflowsConfiguration.value,
	},
	{ value: 'selected', label: i18n.baseText('selfHealing.config.selected') },
]);
const workflowPickerOpen = ref(false);
const workflowPickerItems = computed<ComboboxItem[]>(() =>
	(choices.value?.workflows ?? [])
		.filter(({ id }) => !form.value.workflowIds.includes(id))
		.map(({ id, name }) => ({
			value: id,
			label: name,
			icon: { type: 'icon', value: 'workflow' },
			disabled: reservedWorkflows.value.has(id),
			// Keep the menu open so users can add several workflows in a row.
			onSelect: (event: Event) => {
				event.preventDefault();
				// Reka still emits select for disabled items.
				if (reservedWorkflows.value.has(id)) return;

				addWorkflow(id);
				if (workflowPickerItems.value.length === 0) {
					workflowPickerOpen.value = false;
				}
			},
		})),
);
const projectWorkflowNames = computed(
	() => new Map(choices.value?.workflows.map(({ id, name }) => [id, name])),
);
const subWorkflowScope = useSubWorkflowScope({
	selectedIds: computed(() => form.value.workflowIds),
	projectWorkflowNames,
	includeSubWorkflows: computed(() => form.value.includeSubWorkflows),
});
const selectedWorkflows = computed(() =>
	form.value.workflowIds.map((id) => ({
		id,
		name:
			projectWorkflowNames.value.get(id) ?? i18n.baseText('selfHealing.config.unavailableWorkflow'),
		coverage: subWorkflowScope.coverage.value.get(id),
	})),
);

function coverageNote(coverage: SubWorkflowCoverage | undefined) {
	if (!coverage) return undefined;
	if (coverage.checking) return i18n.baseText('selfHealing.config.subWorkflows.checking');

	const notes = [];
	if (coverage.uncoveredCount > 0) {
		notes.push(
			i18n.baseText('selfHealing.config.subWorkflows.uncovered', {
				adjustToNumber: coverage.uncoveredCount,
				interpolate: { count: String(coverage.uncoveredCount) },
			}),
		);
	}
	if (coverage.externalCount > 0) {
		notes.push(
			i18n.baseText('selfHealing.config.subWorkflows.externalUncovered', {
				adjustToNumber: coverage.externalCount,
				interpolate: { count: String(coverage.externalCount) },
			}),
		);
	}
	return notes.length > 0 ? notes.join(' ') : undefined;
}
const reviewersById = computed(
	() => new Map(choices.value?.reviewers.map((reviewer) => [reviewer.id, reviewer])),
);

function reviewerName(id: string) {
	const reviewer = reviewersById.value.get(id);
	if (!reviewer) return i18n.baseText('selfHealing.config.unavailableReviewer');

	const name = [reviewer.firstName, reviewer.lastName].filter(Boolean).join(' ') || reviewer.email;
	if (id === users.currentUser?.id) {
		return i18n.baseText('selfHealing.config.you', { interpolate: { name } });
	}

	return name;
}

const selectedReviewers = computed(() =>
	form.value.reviewerIds.map((id) => ({
		id,
		user: reviewersById.value.get(id),
	})),
);

const projectMembersLabel = computed(() =>
	i18n.baseText('selfHealing.config.projectMembers', {
		interpolate: { project: choices.value?.project.name ?? '' },
	}),
);

const reviewerPickerItems = computed<ComboboxItem[]>(() => [
	{ value: PROJECT_MEMBERS_OPTION, label: projectMembersLabel.value },
	...(choices.value?.reviewers ?? [])
		.filter(({ id }) => !form.value.reviewerIds.includes(id))
		.map((reviewer) => ({
			value: reviewer.id,
			label: reviewerName(reviewer.id),
			keywords: [reviewer.email],
		}))
		.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
]);

function addWorkflow(id: string) {
	if (!form.value.workflowIds.includes(id)) {
		form.value.workflowIds.push(id);
		void subWorkflowScope.load([id]);
	}
}

function addReviewer(value: ComboboxValue | ComboboxValue[] | undefined) {
	if (value === PROJECT_MEMBERS_OPTION) {
		form.value.includeAllProjectMembers = true;
	} else if (typeof value === 'string' && value && !form.value.reviewerIds.includes(value)) {
		form.value.reviewerIds.push(value);
	}
}

onMounted(() => pageRef.value?.scrollIntoView({ block: 'start' }));

const dirty = computed(
	() => !!savedForm.value && JSON.stringify(form.value) !== JSON.stringify(savedForm.value),
);
const hasReviewers = computed(
	() => form.value.includeAllProjectMembers || form.value.reviewerIds.length > 0,
);
const isFormValid = computed(() => {
	if (!hasReviewers.value) {
		return false;
	}

	if (form.value.scope === 'all') {
		return !hasAllWorkflowsConfiguration.value;
	}

	return (
		form.value.workflowIds.length > 0 &&
		form.value.workflowIds.every((id) => !reservedWorkflows.value.has(id))
	);
});

const title = computed(() =>
	i18n.baseText(isNew.value ? 'selfHealing.config.new' : 'selfHealing.config.edit'),
);

const PREFILL_QUERY_KEYS = Object.values(SELF_HEALING_CONFIG_QUERY);

/** Prefill query values of a new configuration, so a query-only route change can reload the form. */
function prefillQueryKey(query: LocationQuery): string {
	return isNew.value ? JSON.stringify(PREFILL_QUERY_KEYS.map((key) => query[key] ?? null)) : '';
}

function firstQueryValue(key: string) {
	const value = route.query[key];
	return Array.isArray(value) ? value[0] : value;
}

function parseBooleanQuery(value: unknown): boolean | undefined {
	if (value === 'true') return true;
	if (value === 'false') return false;
	return undefined;
}

/**
 * Reads the prefill of a new configuration. Each `workflowIds` value is one whole workflow ID.
 * A link with workflow IDs asks for `selected`, even when none of its IDs can be selected.
 */
function parsePrefillQuery() {
	const rawWorkflowIds = route.query[SELF_HEALING_CONFIG_QUERY.WORKFLOW_IDS];
	const requestedIds = (Array.isArray(rawWorkflowIds) ? rawWorkflowIds : [rawWorkflowIds]).filter(
		(id): id is string => typeof id === 'string' && id.length > 0,
	);
	const workflowIds = new Set(
		requestedIds.filter(
			(id) => projectWorkflowNames.value.has(id) && !reservedWorkflows.value.has(id),
		),
	);

	const scopeValue = firstQueryValue(SELF_HEALING_CONFIG_QUERY.SCOPE);
	const explicitScope = scopeValue === 'all' || scopeValue === 'selected' ? scopeValue : undefined;

	return {
		scope: requestedIds.length > 0 ? 'selected' : explicitScope,
		workflowIds: [...workflowIds],
		includeSubWorkflows: parseBooleanQuery(
			firstQueryValue(SELF_HEALING_CONFIG_QUERY.INCLUDE_SUB_WORKFLOWS),
		),
	};
}

let pendingLoad: symbol | undefined;

async function load() {
	const request = Symbol();
	pendingLoad = request;
	loading.value = true;
	loadError.value = false;
	savedForm.value = undefined;

	try {
		await store.load(props.projectId);
		if (pendingLoad !== request) return;

		const configuration = store.configurations[props.projectId]?.find(
			({ id }) => String(id) === props.configurationId,
		);
		if (!isNew.value && !configuration) {
			throw new Error(
				i18n.baseText(
					isPersonalTab.value
						? 'selfHealing.config.personalNotFound'
						: 'selfHealing.config.notFound',
				),
			);
		}

		if (configuration) {
			form.value = {
				scope: configuration.scope,
				workflowIds: [...configuration.workflowIds],
				reviewerIds: [...configuration.reviewerIds],
				includeAllProjectMembers: configuration.includeAllProjectMembers,
				includeSubWorkflows: configuration.includeSubWorkflows,
				enabled: configuration.enabled,
			};
		} else {
			const currentUserId = users.currentUser?.id;
			const prefill = parsePrefillQuery();
			const scope =
				prefill.scope === 'selected' || hasAllWorkflowsConfiguration.value ? 'selected' : 'all';
			form.value = {
				scope,
				workflowIds: scope === 'selected' ? prefill.workflowIds : [],
				reviewerIds: currentUserId && reviewersById.value.has(currentUserId) ? [currentUserId] : [],
				includeAllProjectMembers: false,
				includeSubWorkflows: prefill.includeSubWorkflows ?? true,
				enabled: true,
			};
		}

		if (isPersonalTab.value) {
			form.value.reviewerIds = [];
			form.value.includeAllProjectMembers = true;
		}

		savedForm.value = structuredClone(toRaw(form.value));
		void subWorkflowScope.load(form.value.workflowIds, { refresh: true });
	} catch (error) {
		if (pendingLoad !== request) return;

		loadError.value = true;
		toast.showError(error, i18n.baseText('selfHealing.config.loadError'));
	} finally {
		if (pendingLoad === request) {
			loading.value = false;
		}
	}
}

watch(
	[() => props.projectId, () => props.configurationId, () => prefillQueryKey(route.query)],
	load,
	{ immediate: true },
);

function discard() {
	if (savedForm.value) {
		form.value = structuredClone(toRaw(savedForm.value));
	}
}

function back() {
	void router.push(
		isPersonalTab.value
			? { name: PERSONAL_SELF_HEALING_VIEW, params: { projectId: props.projectId } }
			: {
					name: VIEWS.PROJECT_SETTINGS,
					params: { projectId: props.projectId, section: 'self-healing' },
				},
	);
}

async function save() {
	saving.value = true;

	try {
		const payload = structuredClone(toRaw(form.value));
		if (payload.scope === 'all') {
			payload.workflowIds = [];
		}

		const { enabled, ...edit } = payload;
		await store.save(
			props.projectId,
			isNew.value ? payload : edit,
			isNew.value ? undefined : Number(props.configurationId),
		);

		form.value = payload;
		savedForm.value = structuredClone(payload);
		toast.showMessage({ title: i18n.baseText('selfHealing.config.saved'), type: 'success' });

		if (isNew.value) back();
	} catch (error) {
		toast.showError(error, i18n.baseText('selfHealing.config.saveError'));
	} finally {
		saving.value = false;
	}
}

async function confirmDiscardChanges() {
	if (!dirty.value) {
		return true;
	}

	const answer = await message.confirm(
		i18n.baseText('selfHealing.config.unsavedMessage'),
		i18n.baseText('selfHealing.config.unsavedTitle'),
		{
			confirmButtonText: i18n.baseText('selfHealing.config.discard'),
			cancelButtonText: i18n.baseText('generic.cancel'),
			type: 'warning',
		},
	);

	return answer === 'confirm';
}

onBeforeRouteLeave(confirmDiscardChanges);
onBeforeRouteUpdate(async (to, from) => {
	if (
		to.params.projectId !== from.params.projectId ||
		to.params.configurationId !== from.params.configurationId ||
		prefillQueryKey(to.query) !== prefillQueryKey(from.query)
	) {
		return await confirmDiscardChanges();
	}

	return true;
});
</script>

<template>
	<div ref="pageRef" :class="$style.page">
		<div :class="$style.backBar">
			<N8nButton variant="ghost" size="small" :class="$style.backButton" @click="back">
				<template #icon><N8nIcon icon="arrow-left" /></template>
				{{
					i18n.baseText(isPersonalTab ? 'selfHealing.config.heading' : 'selfHealing.config.back')
				}}
			</N8nButton>
		</div>
		<N8nSettingsLayout :class="$style.layout" data-test-id="self-healing-config-page">
			<N8nSettingsPageHeader :title="title" :show-docs-link="false">
				<template #description>
					<N8nText size="medium" color="text-base">{{
						i18n.baseText(
							isPersonalTab
								? 'selfHealing.config.personalDescription'
								: 'selfHealing.config.description',
						)
					}}</N8nText>
					<N8nText
						size="medium"
						color="text-base"
						:class="$style.costNote"
						data-test-id="self-healing-cost-note"
						>{{ costNote }}</N8nText
					>
				</template>
			</N8nSettingsPageHeader>
			<SelfHealingAssistantNotice :class="$style.notice" />
			<div v-if="loading" data-test-id="self-healing-config-loading">
				<N8nSettingsSection :title="i18n.baseText('selfHealing.config.scope')">
					<N8nSettingsRowGroup>
						<N8nSettingsRow>
							<template #info>
								<N8nLoading :rows="2" :class="$style.skeleton" />
							</template>
							<template #action>
								<N8nLoading variant="button" />
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
				</N8nSettingsSection>
				<N8nSettingsSection
					v-if="!isPersonalTab"
					:title="i18n.baseText('selfHealing.config.reviewers')"
					:description="i18n.baseText('selfHealing.config.reviewersHelp')"
				>
					<N8nSettingsRowGroup>
						<N8nSettingsRow layout="custom">
							<N8nLoading :class="$style.skeleton" />
						</N8nSettingsRow>
						<N8nSettingsRow>
							<template #info>
								<N8nLoading :rows="2" :class="$style.skeleton" />
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
				</N8nSettingsSection>
			</div>
			<N8nButton v-else-if="loadError" variant="outline" @click="load">{{
				i18n.baseText('selfHealing.config.retry')
			}}</N8nButton>
			<form v-else @submit.prevent="save">
				<N8nSettingsSection :title="i18n.baseText('selfHealing.config.scope')">
					<N8nSettingsRowGroup>
						<N8nSettingsRow
							:title="i18n.baseText('selfHealing.config.workflows')"
							:description="i18n.baseText('selfHealing.config.scopeHelp')"
						>
							<template #action>
								<N8nSegmentControl
									v-model="form.scope"
									:options="scopeOptions"
									:disabled="saving"
									:aria-label="i18n.baseText('selfHealing.config.scope')"
									data-test-id="self-healing-scope"
								/>
							</template>
						</N8nSettingsRow>
						<N8nSettingsRow
							:title="i18n.baseText('selfHealing.config.subWorkflows.toggle')"
							:description="i18n.baseText('selfHealing.config.subWorkflows.description')"
						>
							<template #action>
								<N8nSwitch
									v-model="form.includeSubWorkflows"
									:disabled="saving"
									:aria-label="i18n.baseText('selfHealing.config.subWorkflows.toggle')"
									data-test-id="self-healing-include-sub-workflows"
								/>
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
					<N8nSettingsRowGroup v-if="form.scope === 'selected'">
						<N8nSettingsRow layout="custom">
							<N8nCombobox
								id="self-healing-workflows"
								v-model:open="workflowPickerOpen"
								model-value=""
								:icon="{ type: 'icon', value: 'search' }"
								open-on-click
								:class="$style.searchPicker"
								:items="workflowPickerItems"
								:disabled="saving"
								:aria-label="i18n.baseText('selfHealing.config.workflows')"
								:placeholder="i18n.baseText('selfHealing.config.chooseWorkflows')"
								data-test-id="self-healing-workflows"
								@keydown.enter.prevent
							>
								<template #item-trailing="{ item }">
									<N8nText v-if="item.disabled" size="small" color="text-light">{{
										i18n.baseText('selfHealing.config.workflowReserved')
									}}</N8nText>
								</template>
							</N8nCombobox>
						</N8nSettingsRow>
						<N8nSettingsRow
							v-for="workflow in selectedWorkflows"
							:key="workflow.id"
							:title="workflow.name"
							:description="coverageNote(workflow.coverage)"
							show-visual
							data-test-id="self-healing-selected-workflow"
						>
							<template #visual><N8nIcon icon="workflow" size="large" /></template>
							<template #action>
								<SubWorkflowPill
									v-if="workflow.coverage?.subWorkflows.length"
									:sub-workflows="workflow.coverage.subWorkflows"
								/>
								<N8nIconButton
									icon="x"
									variant="ghost"
									size="small"
									:disabled="saving"
									:aria-label="i18n.baseText('selfHealing.config.removeWorkflow')"
									@click="form.workflowIds = form.workflowIds.filter((id) => id !== workflow.id)"
								/>
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
				</N8nSettingsSection>
				<N8nSettingsSection
					v-if="!isPersonalTab"
					:title="i18n.baseText('selfHealing.config.reviewers')"
					:description="i18n.baseText('selfHealing.config.reviewersHelp')"
				>
					<N8nSettingsRowGroup>
						<N8nSettingsRow layout="custom">
							<N8nCombobox
								id="self-healing-reviewers"
								model-value=""
								open-on-click
								:items="reviewerPickerItems"
								:disabled="saving || form.includeAllProjectMembers"
								:aria-label="i18n.baseText('selfHealing.config.reviewers')"
								:placeholder="i18n.baseText('selfHealing.config.chooseReviewers')"
								data-test-id="self-healing-reviewers"
								@update:model-value="addReviewer"
								@keydown.enter.prevent
							>
								<template #item-leading="{ item }">
									<ProjectMembersIcon
										v-if="item.value === PROJECT_MEMBERS_OPTION"
										:icon="choices?.project.icon"
									/>
									<N8nAvatar
										v-else
										:first-name="reviewersById.get(item.value)?.firstName"
										:last-name="reviewersById.get(item.value)?.lastName"
										size="small"
									/>
								</template>
							</N8nCombobox>
							<N8nText v-if="!hasReviewers" size="small" color="text-light" :class="$style.hint">{{
								i18n.baseText('selfHealing.config.noReviewers')
							}}</N8nText>
							<N8nText
								v-else-if="form.includeAllProjectMembers"
								size="small"
								color="text-light"
								:class="$style.hint"
								>{{ i18n.baseText('selfHealing.config.projectMembersIncluded') }}</N8nText
							>
						</N8nSettingsRow>
						<N8nSettingsRow
							v-if="form.includeAllProjectMembers"
							data-test-id="self-healing-project-members"
						>
							<template #info>
								<div :class="$style.projectMembers">
									<ProjectMembersIcon :icon="choices?.project.icon" size="medium" />
									<N8nText bold color="text-dark" :class="$style.truncate">{{
										projectMembersLabel
									}}</N8nText>
								</div>
							</template>
							<template #action>
								<N8nIconButton
									icon="x"
									variant="ghost"
									size="small"
									:disabled="saving"
									:aria-label="i18n.baseText('selfHealing.config.removeProjectMembers')"
									@click="form.includeAllProjectMembers = false"
								/>
							</template>
						</N8nSettingsRow>
						<N8nSettingsRow
							v-for="reviewer in selectedReviewers"
							:key="reviewer.id"
							data-test-id="self-healing-selected-reviewer"
						>
							<template #info>
								<div :class="$style.person">
									<N8nAvatar
										:first-name="reviewer.user?.firstName"
										:last-name="reviewer.user?.lastName"
										size="small"
									/>
									<div :class="$style.personText">
										<N8nText bold size="medium" color="text-dark" :class="$style.truncate">{{
											reviewerName(reviewer.id)
										}}</N8nText>
										<N8nText
											v-if="
												reviewer.user?.email && (reviewer.user.firstName || reviewer.user.lastName)
											"
											size="small"
											color="text-light"
											:class="$style.truncate"
											>{{ reviewer.user.email }}</N8nText
										>
									</div>
								</div>
							</template>
							<template #action>
								<N8nIconButton
									icon="x"
									variant="ghost"
									size="small"
									:disabled="saving"
									:aria-label="i18n.baseText('selfHealing.config.removeReviewer')"
									@click="form.reviewerIds = form.reviewerIds.filter((id) => id !== reviewer.id)"
								/>
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
				</N8nSettingsSection>
				<div :class="$style.actions">
					<N8nButton
						type="button"
						variant="outline"
						:disabled="saving || (!isNew && !dirty)"
						@click="isNew ? back() : discard()"
						>{{ i18n.baseText(isNew ? 'generic.cancel' : 'selfHealing.config.discard') }}</N8nButton
					>
					<N8nButton
						type="submit"
						:loading="saving"
						:disabled="!isFormValid || (!isNew && !dirty)"
						data-test-id="self-healing-save"
						>{{
							i18n.baseText(isNew ? 'selfHealing.config.createAction' : 'selfHealing.config.save')
						}}</N8nButton
					>
				</div>
			</form>
		</N8nSettingsLayout>
	</div>
</template>

<style module lang="scss">
.costNote {
	display: block;
	margin-top: var(--spacing--2xs);
}

.page {
	width: 100%;
}

.backBar {
	position: sticky;
	top: 0;
	z-index: 1;
	padding: var(--spacing--2xs) var(--spacing--lg) var(--spacing--sm);
	// The page color, so the bar is not a band. It is not transparent, so the form does not
	// show through when it scrolls under the sticky bar.
	background-color: var(--app-shell--content--color--background);
}

.backButton {
	margin-inline-start: calc(-1 * var(--spacing--xs));
}

.layout {
	padding-top: var(--spacing--2xs);
}

/* N8nSettingsLayout puts 48px after the page header. The notice belongs to the header
 * text, so it sits closer, and the form keeps the 48px gap below it. */
.layout .notice {
	margin-block-start: var(--spacing--sm);

	+ * {
		margin-block-start: var(--spacing--2xl);
	}
}

.actions {
	margin-top: var(--spacing--lg);
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}

.searchPicker [data-icon='search'] {
	color: var(--input--placeholder--color);
}

.person {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.personText {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.truncate {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.projectMembers {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	min-width: 0;
}

.hint {
	display: block;
	margin-top: var(--spacing--2xs);
}

.skeleton {
	:global(.el-skeleton__p) {
		margin-top: 0;
	}
}
</style>
