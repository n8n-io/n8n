<script setup lang="ts">
import type { ProjectPolicySummary } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nButton,
	N8nCallout,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import ProjectPoliciesTable from './ProjectPoliciesTable.vue';
import { useTypeProjectAccess } from '../policy-access/useTypeProjectAccess';
import PolicySelectionBar from '../components/PolicySelectionBar.vue';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import { useProjectPolicies } from '../composables/useProjectPolicies';
import AddProjectPolicyDialog from '../policies-landing/AddProjectPolicyDialog.vue';
import { deleteProjectPolicy } from '../type-availability-policies.api';
import {
	INSTANCE_POLICY_VIEW,
	POLICIES_LANDING_VIEW,
	PROJECT_POLICY_VIEW,
} from '../type-availability-policies.constants';

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle();
const telemetry = useTelemetry();
const { entryRouteName, canManageProjectPolicies } = usePolicyAdminAccess();
// The page redirects when this is false, so it renders nothing in the meantime.
const canOpen = computed(
	() => entryRouteName.value === POLICIES_LANDING_VIEW && canManageProjectPolicies.value,
);
const { projects, instance, load } = useProjectPolicies();
const typeAccess = useTypeProjectAccess();
const { picked: pickedType, column: typeAccessColumn } = typeAccess;

const loading = ref(true);
const selection = ref<string[]>([]);

const dialogOpen = ref(false);
const dialogProjectId = ref<string>();

const withoutPolicy = computed(() => (projects.value ?? []).filter((p) => !p.hasPolicy));
const canAdd = computed(() => withoutPolicy.value.length > 0);

async function reload() {
	// A policy change moves the access of the picked type too.
	const [loaded] = await Promise.all([load(), typeAccess.refresh()]);
	loading.value = false;
	return loaded;
}

// A reload can remove a project, or another admin can delete its policy, so the selection keeps
// only the projects that still have one to delete.
watch(projects, (list) => {
	if (!list || selection.value.length === 0) return;
	const deletable = new Set(list.filter((p) => p.hasPolicy).map((p) => p.projectId));
	const kept = selection.value.filter((id) => deletable.has(id));
	if (kept.length !== selection.value.length) selection.value = kept;
});

function onBack() {
	void router.push({ name: POLICIES_LANDING_VIEW });
}

/** A project without a policy has no page to edit yet, so the admin starts one in the dialog. */
function onEdit(project: ProjectPolicySummary | null) {
	if (!project) {
		void router.push({ name: INSTANCE_POLICY_VIEW });
	} else if (project.hasPolicy) {
		telemetry.track(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_PROJECT_TYPE_AVAILABILITY_POLICY,
			{
				project_id: project.projectId,
				source: 'all_projects',
			},
		);
		void router.push({ name: PROJECT_POLICY_VIEW, params: { teamProjectId: project.projectId } });
	} else {
		dialogProjectId.value = project.projectId;
		dialogOpen.value = true;
	}
}

function onAdd() {
	dialogProjectId.value = undefined;
	dialogOpen.value = true;
}

const pendingDelete = ref<{ projects: ProjectPolicySummary[]; bulk: boolean } | null>(null);
const deleting = ref(false);

const selectedProjects = computed(() => {
	const selected = new Set(selection.value);
	return (projects.value ?? []).filter((project) => selected.has(project.projectId));
});

function askToDelete(list: ProjectPolicySummary[], bulk: boolean) {
	if (deleting.value || list.length === 0) return;
	pendingDelete.value = { projects: list, bulk };
}

// `count` picks the plural form of the text, and `values` fill its placeholders.
const t = (key: BaseTextKey, count?: number, values: Record<string, string | number> = {}) =>
	i18n.baseText(key, { adjustToNumber: count, interpolate: values });

const confirmText = computed(() => {
	const pending = pendingDelete.value;
	if (!pending) return { title: '', message: '', action: '' };
	const count = pending.projects.length;
	const name = pending.projects[0].name;
	return {
		title: pending.bulk
			? t('typeAvailabilityPolicies.projectsOverview.bulk.title', count, { count })
			: t('typeAvailabilityPolicies.projectsOverview.delete.title', 1, { name }),
		message: t('typeAvailabilityPolicies.projectsOverview.confirm.message', count),
		action: t('typeAvailabilityPolicies.projectsOverview.confirm.action', count),
	};
});

function isStatus(error: unknown, status: number) {
	return error instanceof ResponseError && error.httpStatusCode === status;
}

async function confirmDelete() {
	const pending = pendingDelete.value;
	if (!pending || deleting.value) return;
	deleting.value = true;

	// The server has no bulk route, so this is one request for each project. The versions are the
	// ones from the list: a change by another admin since then makes the delete fail with 409.
	const results = await Promise.allSettled(
		pending.projects.map(
			async (project) =>
				await deleteProjectPolicy(rootStore.restApiContext, project.projectId, {
					nodeTypesVersion: project.node.version,
					credentialTypesVersion: project.credential.version,
				}),
		),
	);

	const failed = pending.projects.flatMap((project, index) => {
		const result = results[index];
		// A 404 means that the policy is already gone, which is what the admin asked for.
		if (result.status === 'fulfilled' || isStatus(result.reason, 404)) return [];
		return [{ project, reason: result.reason as unknown }];
	});
	const deletedCount = pending.projects.length - failed.length;

	// Only the deleted rows leave the selection. A failed row stays selected, and so does a selected
	// row that was not part of this delete.
	const failedIds = new Set(failed.map(({ project }) => project.projectId));
	const deletedIds = new Set(
		pending.projects.map(({ projectId }) => projectId).filter((id) => !failedIds.has(id)),
	);
	selection.value = selection.value.filter((id) => !deletedIds.has(id));
	const reloaded = await reload();
	// The confirm stays open, with its loading state, until the list is fresh. The admin sees that
	// work goes on, and no second delete can start in the meantime.
	pendingDelete.value = null;
	deleting.value = false;

	if (deletedCount > 0) {
		toast.showMessage({
			type: 'success',
			title: pending.bulk
				? t('typeAvailabilityPolicies.projectsOverview.bulk.success', deletedCount, {
						count: deletedCount,
					})
				: t('typeAvailabilityPolicies.projectsOverview.delete.success', 1, {
						name: pending.projects[0].name,
					}),
			message: pending.bulk
				? t('typeAvailabilityPolicies.projectsOverview.bulk.successMessage')
				: undefined,
		});
		// The table still shows the old list, so it must not look as if the policy is still there.
		if (!reloaded) {
			toast.showMessage({
				type: 'warning',
				title: t('typeAvailabilityPolicies.projectsOverview.reloadError'),
				message: t('typeAvailabilityPolicies.projectsOverview.reloadErrorMessage'),
			});
		}
	}

	if (failed.length > 0) {
		const [{ reason }] = failed;
		const names = failed.map(({ project }) => project.name).join(', ');
		const staleCount = failed.filter((result) => isStatus(result.reason, 409)).length;
		const stale = staleCount
			? t('typeAvailabilityPolicies.projectsOverview.delete.stale', staleCount, {
					count: staleCount,
				})
			: '';
		toast.showMessage({
			type: 'error',
			title: pending.bulk
				? t('typeAvailabilityPolicies.projectsOverview.bulk.error', failed.length, {
						count: failed.length,
					})
				: t('typeAvailabilityPolicies.projectsOverview.delete.error'),
			// A bulk delete always names the projects that failed. A 409 adds why, and does not
			// stand in for the other failures.
			message: pending.bulk
				? [t('typeAvailabilityPolicies.projectsOverview.bulk.errorMessage', 1, { names }), stale]
						.filter(Boolean)
						.join(' ')
				: stale || (reason instanceof Error ? reason.message : String(reason)),
		});
	}
}

function onConfirmOpenChange(open: boolean) {
	// The confirm stays open while the requests run, so the result has a place to settle.
	if (!open && !deleting.value) pendingDelete.value = null;
}

onMounted(() => {
	// The Policies row skips the landing page for some users, and a direct link must skip it too.
	if (!canOpen.value) {
		void router.replace({ name: entryRouteName.value });
		return;
	}
	documentTitle.set(i18n.baseText('typeAvailabilityPolicies.projectsOverview.title'));
	void reload();
});
</script>

<template>
	<N8nSettingsLayout
		v-if="canOpen"
		show-back
		full-width
		:back-label="i18n.baseText('typeAvailabilityPolicies.landing.title')"
		:class="$style.layout"
		data-test-id="project-policies-overview-view"
		@back="onBack"
	>
		<div :class="$style.header">
			<N8nSettingsPageHeader
				:class="$style.headerText"
				:title="i18n.baseText('typeAvailabilityPolicies.projectsOverview.title')"
				:description="i18n.baseText('typeAvailabilityPolicies.projectsOverview.description')"
				:show-docs-link="false"
			/>
			<N8nTooltip v-if="projects" :disabled="canAdd">
				<template #content>
					{{
						projects.length === 0
							? i18n.baseText('typeAvailabilityPolicies.landing.projects.noTeamProjects')
							: i18n.baseText('typeAvailabilityPolicies.landing.projects.allHavePolicy')
					}}
				</template>
				<N8nButton
					variant="outline"
					size="large"
					icon="plus"
					:disabled="!canAdd"
					data-test-id="project-policies-add"
					@click="onAdd"
				>
					{{ i18n.baseText('typeAvailabilityPolicies.landing.projects.add') }}
				</N8nButton>
			</N8nTooltip>
		</div>
		<template v-if="projects && instance">
			<ProjectPoliciesTable
				v-model:selection="selection"
				v-model:selected-type="pickedType"
				:projects="projects"
				:instance="instance"
				:type-access="typeAccessColumn"
				@edit="onEdit"
				@delete="(project) => askToDelete([project], false)"
			/>
			<PolicySelectionBar :count="selection.length" :busy="deleting" @clear="selection = []">
				<template #actions>
					<!-- Not `loading`: it disables the native button, which loses the keyboard focus. -->
					<N8nButton
						variant="outline"
						:disabled="deleting"
						focusable-when-disabled
						data-test-id="project-policies-bulk-delete"
						data-attr="project-policies-bulk-delete"
						:label="i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.action')"
						@click="askToDelete(selectedProjects, true)"
					/>
				</template>
			</PolicySelectionBar>
		</template>
		<N8nCallout v-else-if="!loading" theme="danger" data-test-id="project-policies-load-error">
			{{ i18n.baseText('typeAvailabilityPolicies.projectsOverview.loadError') }}
			<template #trailingContent>
				<N8nButton variant="outline" size="small" @click="reload">
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</template>
		</N8nCallout>

		<AddProjectPolicyDialog
			v-model:open="dialogOpen"
			:projects="withoutPolicy"
			:initial-project-id="dialogProjectId"
			@list-changed="reload"
		/>
		<N8nAlertDialog
			:open="pendingDelete !== null"
			:title="confirmText.title"
			:description="confirmText.message"
			:action-label="confirmText.action"
			:loading="deleting"
			action-variant="destructive"
			size="medium"
			@action="confirmDelete"
			@update:open="onConfirmOpenChange"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

.layout {
	@include settings-subpage.layout;
}

.header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--lg);
}

.headerText {
	flex: 1;
	min-width: 0;
}

/* The wrapper hides the <header> from the layout's `> header + *` rule, so the gap is set here. The
   doubled class wins over the layout rule on specificity. */
.layout .header + * {
	margin-block-start: var(--spacing--2xl);
}
</style>
