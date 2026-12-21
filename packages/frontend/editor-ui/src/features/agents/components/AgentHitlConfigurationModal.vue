<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue';
import { useRouter } from 'vue-router';
import {
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nSelect2,
	N8nItemGroup,
	N8nText,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useI18n } from '@n8n/i18n';
import type { AgentHitlConfiguration } from '@n8n/api-types';
import type { AgentHitlContext } from './agent-hitl.types';
import {
	approvalName,
	type ApprovalDestination,
} from '@/features/agents/utils/approvalDestination';
import { hitlConfigurationToolKeys, hitlToolKeys } from '@/features/agents/utils/hitlConfiguration';
import AgentApprovalDestinationMenu from './AgentApprovalDestinationMenu.vue';
import AgentFormSettingRow from './AgentFormSettingRow.vue';
import AgentHitlToolsSelect from './AgentHitlToolsSelect.vue';
import AgentModal from './modals/AgentModal.vue';

const props = defineProps<{
	projectId: string;
	context: AgentHitlContext;
	configuration: AgentHitlConfiguration;
	hideRemove?: boolean;
}>();
const emit = defineEmits<{
	save: [configuration: AgentHitlConfiguration, toolKeys?: string[]];
	close: [];
	remove: [];
}>();
const i18n = useI18n();
const destinationLabelId = useId();
const router = useRouter();
const workflowList = useWorkflowsListStore();
const destination = ref<ApprovalDestination>({
	...props.configuration,
	name:
		props.configuration.method === 'channel'
			? (props.configuration.recipient.name ?? props.configuration.recipient.id)
			: approvalName(props.configuration),
});
const customName = ref(props.configuration.nameOverridden ? props.configuration.name : '');
const name = computed({
	get: () => customName.value.trim() || destination.value.name,
	set: (value: string) => {
		customName.value = value;
	},
});
const expiry = ref(props.configuration.expirySeconds);
const expiryOptions = [
	{ value: 'none', label: i18n.baseText('agents.hitl.expiry.none') },
	{ value: '3600', label: i18n.baseText('agents.hitl.expiry.hour') },
	{ value: '86400', label: i18n.baseText('agents.hitl.expiry.day') },
	{ value: '604800', label: i18n.baseText('agents.hitl.expiry.week') },
];
const toolKeys = ref(hitlConfigurationToolKeys(props.context.getConfig(), props.configuration.id));
const toolsChanged = ref(false);
const hasTools = computed(() => hitlToolKeys(props.context.getConfig()).length > 0);

const usedByGuardrails = computed(() => {
	const guardrails = props.context.getConfig()?.config?.guardrails;
	const id = props.configuration.id;
	return [...(guardrails?.tools ?? []), ...(guardrails?.main ?? [])].filter(
		(guardrail) => guardrail.approvalConfigurationId === id,
	);
});

onMounted(async () => {
	const selected = destination.value;
	if (selected.method !== 'workflow') return;
	try {
		const [workflow] = await workflowList.searchWorkflows({
			projectId: props.projectId,
			ids: [selected.workflowId],
			select: ['id', 'name'],
		});
		if (workflow && destination.value === selected) selected.name = workflow.name;
	} catch {
		// Keep the saved label if the workflow is unavailable.
	}
});

function updateExpiry(value: unknown) {
	const seconds = Number(value);
	if (value === 'none') expiry.value = undefined;
	else if (seconds === 3600 || seconds === 86400 || seconds === 604800) expiry.value = seconds;
}
function openWorkflow() {
	if (destination.value.method !== 'workflow' || !destination.value.workflowId) return;
	const { href } = router.resolve({
		name: VIEWS.WORKFLOW,
		params: { workflowId: destination.value.workflowId },
	});
	window.open(href, '_blank', 'noopener,noreferrer');
}
function save() {
	emit(
		'save',
		{
			...destination.value,
			id: props.configuration.id,
			name: name.value.trim(),
			nameOverridden: Boolean(customName.value.trim()),
			expirySeconds: expiry.value,
		},
		toolsChanged.value ? toolKeys.value : undefined,
	);
}
</script>

<template>
	<AgentModal :open="true" v-model:title="name" editable-title stacked @update:open="emit('close')">
		<div :class="$style.fields">
			<N8nItemGroup divider="none" :class="$style.group">
				<div :class="$style.row">
					<AgentFormSettingRow
						v-slot="{ controlProps }"
						action-max-width="50%"
						:title="i18n.baseText('agents.hitl.mcpRoute')"
						:description="i18n.baseText('agents.hitl.destinationHint')"
					>
						<div :class="$style.destinationControl">
							<AgentApprovalDestinationMenu
								:context="context"
								:project-id="projectId"
								:workflow-only="usedByGuardrails.length > 0"
								placement="bottom-end"
								:label="i18n.baseText('agents.hitl.mcpRoute')"
								@select="destination = $event"
							>
								<template #trigger>
									<N8nButton
										:aria-labelledby="`${controlProps['aria-labelledby']} ${destinationLabelId}`"
										:aria-describedby="controlProps['aria-describedby']"
										variant="outline"
										size="small"
										:class="$style.selectTrigger"
										data-testid="agent-hitl-destination"
									>
										<N8nIcon
											:icon="destination.method === 'workflow' ? 'workflow' : destination.channel"
											size="small"
											:class="$style.selectIcon"
											aria-hidden="true"
										/>
										<span :id="destinationLabelId" :class="$style.selectLabel">{{
											destination.name
										}}</span>
										<N8nIcon
											icon="chevron-down"
											size="small"
											color="text-light"
											:class="$style.selectChevron"
											aria-hidden="true"
										/>
									</N8nButton>
								</template>
							</AgentApprovalDestinationMenu>
							<N8nIconButton
								v-if="destination.method === 'workflow' && destination.workflowId"
								icon="external-link"
								variant="ghost"
								size="small"
								:class="$style.openWorkflowButton"
								:title="i18n.baseText('agents.toolConfig.workflow.target.open')"
								:aria-label="i18n.baseText('agents.toolConfig.workflow.target.open')"
								data-testid="agent-hitl-destination-open"
								@click="openWorkflow"
							/>
						</div>
					</AgentFormSettingRow>
					<N8nText
						v-if="usedByGuardrails.length > 0"
						size="small"
						:class="$style.hint"
						data-testid="agent-hitl-guardrail-destination-hint"
					>
						{{ i18n.baseText('agents.hitl.guardrailDestinationHint') }}
					</N8nText>
				</div>
			</N8nItemGroup>
			<N8nItemGroup divider="none" :class="$style.group">
				<div v-if="hasTools" :class="$style.row">
					<AgentHitlToolsSelect
						embedded
						:model-value="toolKeys"
						:config="context.getConfig()"
						:get-custom-tool-name="context.getCustomToolName"
						@update:model-value="
							toolKeys = $event;
							toolsChanged = true;
						"
					/>
				</div>
				<AgentFormSettingRow
					v-slot="{ controlProps }"
					:class="$style.row"
					:title="i18n.baseText('agents.hitl.expiry')"
				>
					<div :class="$style.expiryControl">
						<N8nSelect2
							v-bind="controlProps"
							:model-value="String(expiry ?? 'none')"
							:items="expiryOptions"
							:teleported="false"
							data-testid="agent-hitl-expiry"
							@update:model-value="updateExpiry"
						/>
					</div>
				</AgentFormSettingRow>
			</N8nItemGroup>
		</div>
		<template v-if="!hideRemove" #footerLeft>
			<N8nButton
				variant="ghost"
				icon="trash-2"
				data-testid="agent-hitl-remove"
				@click="emit('remove')"
			>
				{{ i18n.baseText('agents.builder.tools.remove') }}
			</N8nButton>
		</template>
		<template #footerActions>
			<N8nButton
				:label="i18n.baseText('agents.hitl.save')"
				data-testid="agent-hitl-save"
				@click="save"
			/>
		</template>
	</AgentModal>
</template>

<style module lang="scss">
.fields {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
.group {
	--n8n-item-group--shadow: none;

	overflow: visible;
	background: transparent;
}
.row {
	padding: var(--spacing--sm) var(--spacing--md);
}
.group > * + * {
	border-top: var(--border);
}
.destinationControl {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
	max-width: 100%;
}
.selectTrigger {
	width: fit-content;
	max-width: 100%;
	min-width: 0;
	grid-template-columns: minmax(0, 1fr);

	> * {
		min-width: 0;
		max-width: 100%;
	}
}
.selectIcon {
	flex-shrink: 0;
}
.selectLabel {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.selectChevron {
	margin-inline-start: auto;
	flex-shrink: 0;
}
.openWorkflowButton {
	flex-shrink: 0;
}
.hint {
	display: block;
	margin-top: var(--spacing--3xs);
	color: var(--text-color--subtler);
}

/* Fixed width with slack, so the expiry value never truncates. The row keeps
   the control at its right end. */
.expiryControl {
	width: 10rem;
}
</style>
