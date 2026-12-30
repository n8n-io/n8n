<script lang="ts" setup>
import ExecutionsTime from '../ExecutionsTime.vue';
import GlobalExecutionsListItemQueuedTooltip from './GlobalExecutionsListItemQueuedTooltip.vue';
import { useExecutionHelpers } from '../../composables/useExecutionHelpers';
import { useI18n } from '@n8n/i18n';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { PermissionsRecord } from '@n8n/permissions';
import { checkExhaustive } from '@/app/utils/typeGuards';
import type { DropdownMenuItemProps, IconColor } from '@n8n/design-system';
import type { ExecutionStatus, ExecutionSummary } from 'n8n-workflow';
import type { ExecutionRunBy as RunBy } from '@n8n/api-types';
import ExecutionRunBy from '@/features/execution/executions/components/ExecutionRunBy.vue';
import { executionStarter } from '@/features/execution/executions/executionStarter';
import { isIndefiniteWait } from 'n8n-workflow';
import { computed, ref, useCssModule } from 'vue';
import { N8nSpinner, type IconName } from '@n8n/design-system';

import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nTooltip,
} from '@n8n/design-system';
import PrivateCredentialIcon from '@/features/resolvers/components/PrivateCredentialIcon.vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import EngineBadge from '@/app/components/EngineBadge.vue';
import {
	getExecutionEngine,
	getSelfHealingBadgeLabel,
} from '@/features/execution/executions/executions.utils';
import type { SelfHealingResultOutcome } from '@n8n/api-types';
type Command = 'viewFix' | 'fixWithAssistant' | 'retrySaved' | 'retryOriginal' | 'delete';

const emit = defineEmits<{
	stop: [data: ExecutionSummary];
	select: [data: ExecutionSummary];
	retrySaved: [data: ExecutionSummary];
	retryOriginal: [data: ExecutionSummary];
	delete: [data: ExecutionSummary];
	fixWithAssistant: [data: ExecutionSummary];
	viewFix: [data: ExecutionSummary];
	goToUpgrade: [];
}>();

const props = withDefaults(
	defineProps<{
		execution: ExecutionSummary & { runBy?: RunBy };
		selected?: boolean;
		workflowName?: string;
		workflowPermissions: PermissionsRecord['workflow'];
		executionPermissions?: PermissionsRecord['execution'];
		concurrencyCap: number;
		isCloudDeployment?: boolean;
		/** True when the user can open the Assistant. The menu offers it only for failed executions. */
		canFixWithAssistant?: boolean;
		/** The outcome of the open self-healing result for this execution, if there is one. */
		fixOutcome?: SelfHealingResultOutcome;
	}>(),
	{
		selected: false,
		workflowName: '',
		executionPermissions: () => ({}),
	},
);

const style = useCssModule();
const locale = useI18n();
const executionHelpers = useExecutionHelpers();
const settingsStore = useSettingsStore();

const engine = computed(() => getExecutionEngine(props.execution.id));
// The account that started the execution, else its source, for the "Started by" column.
const starter = computed(() => executionStarter(props.execution.runBy, props.execution.mode));
const engineTooltip = computed(() =>
	locale.baseText('executionsList.engine.tooltip', { interpolate: { engine: engine.value } }),
);

const isStopping = ref(false);

const isRunning = computed(() => props.execution.status === 'running');

const isWaitTillIndefinite = computed(() => {
	if (!props.execution.waitTill) {
		return false;
	}

	return isIndefiniteWait(new Date(props.execution.waitTill));
});

const isRetriable = computed(() => executionHelpers.isExecutionRetriable(props.execution));

const actionItems = computed((): Array<DropdownMenuItemProps<Command>> => {
	const items: Array<DropdownMenuItemProps<Command>> = [];
	const canFix = props.canFixWithAssistant && errorStatuses.includes(props.execution.status);
	const hasFix = props.fixOutcome !== undefined;
	const hasLeadItem = hasFix || canFix;

	// A self-healing result replaces "Fix with Assistant", so the two never show together.
	if (hasFix) {
		items.push({
			id: 'viewFix',
			label: locale.baseText('executionsList.selfHealing.viewFix'),
			icon: { type: 'icon', value: 'inbox' },
			testId: 'execution-view-fix-dropdown-item',
		});
	} else if (canFix) {
		items.push({
			id: 'fixWithAssistant',
			label: locale.baseText('executionsList.fixWithAssistant'),
			icon: { type: 'icon', value: 'n8n-assistant' },
			testId: 'execution-fix-with-assistant-dropdown-item',
		});
	}

	if (isRetriable.value) {
		items.push(
			{
				id: 'retrySaved',
				label: locale.baseText('executionsList.retryWithCurrentlySavedWorkflow'),
				disabled: !props.workflowPermissions.execute,
				testId: 'execution-retry-saved-dropdown-item',
				divided: hasLeadItem,
			},
			{
				id: 'retryOriginal',
				label: locale.baseText('executionsList.retryWithOriginalWorkflow'),
				disabled: !props.workflowPermissions.execute,
				testId: 'execution-retry-original-dropdown-item',
			},
		);
	}

	items.push({
		id: 'delete',
		label: locale.baseText('generic.delete'),
		disabled: !props.executionPermissions.delete,
		testId: 'execution-delete-dropdown-item',
		destructive: true,
		divided: hasLeadItem && !isRetriable.value,
	});

	return items;
});

const EXECUTION_STATUS = {
	CRASHED: 'crashed',
	ERROR: 'error',
	WAITING: 'waiting',
	SUCCESS: 'success',
	NEW: 'new',
	RUNNING: 'running',
	UNKNOWN: 'unknown',
	CANCELED: 'canceled',
} as const;

const executionIconStatusDictionary: Record<ExecutionStatus, { icon: IconName; color: IconColor }> =
	{
		[EXECUTION_STATUS.CRASHED]: {
			icon: 'x-circle-filled',
			color: 'danger',
		},
		[EXECUTION_STATUS.ERROR]: {
			icon: 'x-circle-filled',
			color: 'danger',
		},
		[EXECUTION_STATUS.WAITING]: {
			icon: 'hourglass-filled',
			color: 'secondary',
		},
		[EXECUTION_STATUS.SUCCESS]: {
			icon: 'check-circle-filled',
			color: 'success',
		},
		[EXECUTION_STATUS.NEW]: {
			icon: 'circle-dashed-filled',
			color: 'foreground-xdark',
		},
		[EXECUTION_STATUS.RUNNING]: {
			icon: 'spinner-filled',
			color: 'secondary',
		},
		[EXECUTION_STATUS.UNKNOWN]: {
			icon: 'question-circle-filled',
			color: 'foreground-xdark',
		},
		[EXECUTION_STATUS.CANCELED]: {
			icon: 'slash-circle-filled',
			color: 'foreground-xdark',
		},
	};

const errorStatuses: ExecutionStatus[] = [EXECUTION_STATUS.ERROR, EXECUTION_STATUS.CRASHED];
const classes = computed(() => {
	return {
		[style.dangerBg]: errorStatuses.includes(props.execution.status),
	};
});

const formattedStartedAtDate = computed(() => {
	return props.execution.startedAt
		? executionHelpers.formatDate(props.execution.startedAt)
		: locale.baseText('executionsList.startingSoon');
});

const formattedWaitTillDate = computed(() => {
	return props.execution.waitTill ? executionHelpers.formatDate(props.execution.waitTill) : '';
});

const formattedStoppedAtDate = computed(() => {
	return props.execution.stoppedAt
		? locale.displayTimer(
				new Date(props.execution.stoppedAt).getTime() -
					new Date(props.execution.startedAt ?? props.execution.createdAt).getTime(),
				true,
			)
		: '';
});

function getStatusLabel(status: ExecutionStatus) {
	if (status === EXECUTION_STATUS.CRASHED) {
		return locale.baseText('executionsList.error');
	}
	return locale.baseText(`executionsList.${status}`);
}

const statusRender = computed(() => {
	return {
		...executionIconStatusDictionary[props.execution.status],
		label: getStatusLabel(props.execution.status),
	};
});

function onStopExecution() {
	isStopping.value = true;
	emit('stop', props.execution);
}

function onSelect() {
	emit('select', props.execution);
}

async function handleActionItemClick(commandData: Command) {
	switch (commandData) {
		case 'viewFix':
			emit('viewFix', props.execution);
			break;
		case 'fixWithAssistant':
			emit('fixWithAssistant', props.execution);
			break;
		case 'retrySaved':
			emit('retrySaved', props.execution);
			break;
		case 'retryOriginal':
			emit('retryOriginal', props.execution);
			break;
		case 'delete':
			emit('delete', props.execution);
			break;
		default:
			checkExhaustive(commandData);
	}
}
</script>
<template>
	<tr :class="classes">
		<td>
			<N8nCheckbox
				:model-value="selected"
				data-test-id="select-execution-checkbox"
				:disabled="!Boolean(execution.id && execution.stoppedAt)"
				class="mb-0"
				:style="{ marginTop: '-3px' }"
				@update:model-value="onSelect"
			/>
		</td>
		<td>
			<N8nTooltip :content="execution.workflowName || workflowName" placement="top">
				<RouterLink
					:to="{
						name: VIEWS.EXECUTION_PREVIEW,
						params: { workflowId: execution.workflowId, executionId: execution.id },
					}"
					:class="$style.workflowName"
					target="_blank"
				>
					{{ execution.workflowName || workflowName }}
				</RouterLink>
			</N8nTooltip>
		</td>
		<td data-test-id="execution-status">
			<GlobalExecutionsListItemQueuedTooltip
				v-if="isWaitTillIndefinite || execution.status === EXECUTION_STATUS.NEW"
				:status="props.execution.status"
				:concurrency-cap="props.concurrencyCap"
				:is-cloud-deployment="props.isCloudDeployment"
				@go-to-upgrade="emit('goToUpgrade')"
			>
				<div :class="$style.status">
					<N8nIcon size="medium" :icon="statusRender.icon" :color="statusRender.color" />
					{{ statusRender.label }}
				</div>
			</GlobalExecutionsListItemQueuedTooltip>
			<N8nTooltip
				v-else
				:disabled="execution.status !== EXECUTION_STATUS.WAITING"
				:content="
					locale.baseText('executionsList.statusWaiting', {
						interpolate: { status: execution.status, time: formattedWaitTillDate },
					})
				"
			>
				<div :class="$style.status">
					<N8nSpinner
						v-if="isRunning"
						type="dots"
						size="medium"
						style="color: var(--color--secondary)"
					/>
					<N8nIcon v-else size="medium" :icon="statusRender.icon" :color="statusRender.color" />
					{{ statusRender.label }}
					<N8nBadge v-if="fixOutcome" data-test-id="execution-self-healing-badge">
						{{ getSelfHealingBadgeLabel(fixOutcome) }}
					</N8nBadge>
				</div>
			</N8nTooltip>
		</td>
		<td>
			{{ formattedStartedAtDate }}
		</td>
		<td data-test-id="execution-run-by">
			<ExecutionRunBy v-if="starter" :run-by="starter" variant="name" />
		</td>
		<td data-test-id="execution-time">
			<template v-if="formattedStoppedAtDate">
				{{ formattedStoppedAtDate }}
			</template>
			<ExecutionsTime v-else :start-time="execution.startedAt ?? execution.createdAt" />
		</td>
		<td>
			<template v-if="execution.id && settingsStore.isEngineV2Enabled">
				<EngineBadge :engine="engine" class="mr-3xs" data-test-id="execution-engine-badge" />
				<N8nTooltip :content="engineTooltip" placement="top">
					<span data-test-id="execution-id">{{ execution.id }}</span>
				</N8nTooltip>
			</template>
			<span v-else-if="execution.id">{{ execution.id }}</span>
			<span v-if="execution.retryOf">
				<br />
				<small> ({{ locale.baseText('executionsList.retryOf') }} {{ execution.retryOf }}) </small>
			</span>
			<span v-else-if="execution.retrySuccessId">
				<br />
				<small>
					({{ locale.baseText('executionsList.successRetry') }} {{ execution.retrySuccessId }})
				</small>
			</span>
		</td>
		<td :class="$style.modeCell">
			<N8nTooltip
				v-if="execution.mode === 'manual'"
				:content="locale.baseText('executionsList.manualExecution')"
				placement="top"
			>
				<N8nIcon icon="flask-conical" />
			</N8nTooltip>
			<N8nTooltip
				v-else-if="execution.mode === 'chat'"
				:content="locale.baseText('executionsList.chatExecution')"
				placement="top"
			>
				<N8nIcon icon="messages-square" />
			</N8nTooltip>
			<PrivateCredentialIcon
				v-if="execution.usedPrivateCredentials"
				data-test-id="global-execution-private-credential"
				:tooltip-text="locale.baseText('executions.privateCredential.tooltip')"
			/>
		</td>
		<td>
			<N8nButton
				variant="ghost"
				v-if="!execution.stoppedAt || execution.waitTill"
				data-test-id="stop-execution-button"
				:loading="isStopping"
				:disabled="isStopping"
				@click.stop="onStopExecution"
			>
				{{ locale.baseText('executionsList.stop') }}
			</N8nButton>
		</td>
		<td>
			<N8nDropdownMenu
				v-if="!isRunning"
				:items="actionItems"
				placement="bottom-end"
				@select="handleActionItemClick"
			>
				<template #trigger>
					<N8nIconButton
						variant="outline"
						icon="ellipsis"
						:aria-label="
							locale.baseText('executionsList.moreActions', { interpolate: { id: execution.id } })
						"
						data-test-id="execution-actions-menu"
						@click.stop
					/>
				</template>
			</N8nDropdownMenu>
		</td>
	</tr>
</template>

<style lang="scss" module>
.modeCell {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);

	/* Normalize icon wrappers so SVG baseline doesn't shift relative to tooltip spans */
	:deep(svg),
	:deep(span) {
		display: inline-flex;
		align-items: center;
	}
}

.status {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

tr.dangerBg {
	background-color: rgba(215, 56, 58, 0.1);
}

.workflowName {
	display: inline-block;
	overflow: hidden;
	text-overflow: ellipsis;
	line-height: 1.2;
	max-width: 100%;
	color: var(--color--text--shade-1);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
	max-width: 450px;
}
</style>
