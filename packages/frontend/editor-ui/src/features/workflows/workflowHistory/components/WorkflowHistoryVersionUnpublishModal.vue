<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { DependencyType, ResolvedDependency } from '@n8n/api-types';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import uniqBy from 'lodash/uniqBy';
import { useDependencies } from '@/app/composables/useDependencies';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useUIStore } from '@/app/stores/ui.store';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import { MCP_SERVER_VIEW } from '@n8n/frontend-module-mcp-servers';
import type { EventBus } from '@n8n/utils/event-bus';

import { N8nAlertDialog, N8nIcon, N8nLink, N8nScrollArea, N8nText } from '@n8n/design-system';

export type WorkflowHistoryVersionUnpublishModalEventBusEvents = {
	unpublish: undefined;
	cancel: undefined;
};

/** Dependents that run the published version, so they break when it goes away. */
const AFFECTED_TYPES: DependencyType[] = [
	'workflowParent',
	'errorWorkflowParent',
	'agentUsage',
	'mcpServerUsage',
];

const props = defineProps<{
	modalName: string;
	data: {
		workflowId: string;
		workflowName: string;
		eventBus: EventBus<WorkflowHistoryVersionUnpublishModalEventBusEvents>;
	};
}>();

// Experiment cleanup (169_clarify_publishing)
const i18n = useClarifyPublishingI18n();
// EOF Experiment cleanup
const router = useRouter();
const uiStore = useUIStore();
const modalOpen = computed(() => uiStore.modalsById[props.modalName]?.open === true);
const { fetchDependencies, getDependencies } = useDependencies();
const unpublishing = ref(false);

onMounted(async () => {
	await fetchDependencies([props.data.workflowId], 'workflow');
});

const hrefFor = (dep: ResolvedDependency): string | undefined => {
	if (dep.type === 'agentUsage') {
		if (!dep.projectId) return undefined;
		return router.resolve({
			name: AGENT_BUILDER_VIEW,
			params: { projectId: dep.projectId, agentId: dep.id },
		}).href;
	}
	if (dep.type === 'mcpServerUsage') {
		if (!dep.projectId) return undefined;
		return router.resolve({
			name: MCP_SERVER_VIEW,
			params: { projectId: dep.projectId, serverId: dep.id },
		}).href;
	}
	return router.resolve({ name: VIEWS.WORKFLOW, params: { workflowId: dep.id } }).href;
};

/**
 * A server runs the published workflow only from its own published version, because its preview
 * runs the draft, and only while the workflow is in the project of the server.
 */
const runsPublishedWorkflow = (dep: ResolvedDependency) =>
	dep.type !== 'mcpServerUsage' || (!dep.moved && (dep.versions?.includes('published') ?? true));

const affectedDependencies = computed(() => {
	const dependencies = getDependencies(props.data.workflowId, 'workflow')?.dependencies ?? [];
	const affected = AFFECTED_TYPES.flatMap((type) =>
		dependencies.filter((dep) => dep.type === type && runsPublishedWorkflow(dep)),
	);
	// A workflow can be a parent and an error workflow parent at once. Other types do not repeat.
	const uniqueAffected = uniqBy(affected, (dep) =>
		dep.type === 'workflowParent' || dep.type === 'errorWorkflowParent'
			? `workflow:${dep.id}`
			: `${dep.type}:${dep.id}`,
	);
	return uniqueAffected.map((dep) => ({ ...dep, href: hrefFor(dep) }));
});

const hiddenAffectedCount = computed(
	() => getDependencies(props.data.workflowId, 'workflow')?.inaccessibleAffectedCount ?? 0,
);

const affectedCount = computed(() => affectedDependencies.value.length + hiddenAffectedCount.value);

const onCancel = (): void => {
	props.data.eventBus.emit('cancel');
};

function closeDialog() {
	// The in-flight unpublish still finishes and shows its result. Closing here would hide that.
	if (uiStore.modalsById[props.modalName]?.open !== true || unpublishing.value) return;
	onCancel();
	uiStore.closeModal(props.modalName);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) closeDialog();
}

const onUnpublish = () => {
	unpublishing.value = true;
	props.data.eventBus.emit('unpublish');
	// Modal will be closed by parent after API call completes
};

onBeforeUnmount(() => {
	unpublishing.value = false;
});
</script>

<template>
	<N8nAlertDialog
		:open="modalOpen"
		size="medium"
		action-variant="solid"
		:loading="unpublishing"
		:title="i18n.baseText('workflowHistory.action.unpublish.modal.title')"
		:description="
			i18n.baseText('workflowHistory.action.unpublish.modal.description', {
				interpolate: { workflowName: props.data.workflowName },
			})
		"
		:cancel-label="i18n.baseText('generic.cancel')"
		:action-label="i18n.baseText('workflowHistory.action.unpublish.modal.button.unpublish')"
		@action="onUnpublish"
		@update:open="onDialogOpenUpdate"
	>
		<div v-if="affectedCount > 0" :class="$style.content" :data-test-id="`${modalName}-modal`">
			<N8nIcon :class="$style.icon" icon="triangle-alert" color="warning" size="xlarge" />
			<div :class="$style.body">
				<N8nText size="medium">
					{{
						i18n.baseText('workflowHistory.action.unpublish.modal.affected', {
							adjustToNumber: affectedCount,
							interpolate: { count: affectedCount },
						})
					}}
				</N8nText>
				<div :class="$style.affected" data-test-id="workflow-unpublish-affected-resources">
					<N8nText size="small" color="text-light" bold>
						{{ i18n.baseText('workflowHistory.action.unpublish.modal.usedBy') }}
					</N8nText>
					<N8nScrollArea max-height="30vh" type="auto">
						<ul v-if="affectedDependencies.length > 0" :class="$style.list">
							<li v-for="dep in affectedDependencies" :key="`${dep.type}-${dep.id}`">
								<N8nLink v-if="dep.href" :to="dep.href" new-window size="medium">
									{{ dep.name }}
								</N8nLink>
								<N8nText v-else size="medium">{{ dep.name }}</N8nText>
							</li>
						</ul>
						<N8nText v-if="hiddenAffectedCount > 0" size="small" color="text-light">
							{{
								i18n.baseText('workflows.dependencies.hiddenNotice', {
									adjustToNumber: hiddenAffectedCount,
									interpolate: { count: String(hiddenAffectedCount) },
								})
							}}
						</N8nText>
					</N8nScrollArea>
				</div>
			</div>
		</div>
	</N8nAlertDialog>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: row;
	align-items: start;
	gap: var(--spacing--xs);
}

.icon {
	flex-shrink: 0;
	margin-top: var(--spacing--4xs);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
}

.affected {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.list {
	margin: 0;
	padding-left: var(--spacing--md);
	list-style: disc;
}
</style>
