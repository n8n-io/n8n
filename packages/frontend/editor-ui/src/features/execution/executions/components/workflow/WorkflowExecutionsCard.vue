<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useRoute } from 'vue-router';
import type { IExecutionUIData } from '../../composables/useExecutionHelpers';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useInjectWorkflowId } from '@/app/composables/useInjectWorkflowId';
import {
	createExecutionDataId,
	hasExecutionDataStore,
	useExecutionDataStore,
} from '@/app/stores/executionData.store';
import ExecutionsTime from '../ExecutionsTime.vue';
import { useExecutionHelpers } from '../../composables/useExecutionHelpers';
import type { ExecutionSummary } from 'n8n-workflow';
import type { ExecutionRunBy as RunBy } from '@n8n/api-types';
import ExecutionRunBy from '@/features/execution/executions/components/ExecutionRunBy.vue';
import { executionStarter } from '@/features/execution/executions/executionStarter';
import { useI18n } from '@n8n/i18n';
import type { PermissionsRecord } from '@n8n/permissions';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { toDayMonth, toTime } from '@/app/utils/formatters/dateFormatter';
import PrivateCredentialIcon from '@/features/resolvers/components/PrivateCredentialIcon.vue';
import EngineBadge from '@/app/components/EngineBadge.vue';
import {
	getExecutionEngine,
	getSelfHealingBadgeLabel,
} from '@/features/execution/executions/executions.utils';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nIcon,
	N8nSpinner,
	N8nTags,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
const props = defineProps<{
	execution: ExecutionSummary & { runBy?: RunBy };
	highlight?: boolean;
	showGap?: boolean;
	workflowPermissions: PermissionsRecord['workflow'];
}>();

const emit = defineEmits<{
	retryExecution: [{ execution: ExecutionSummary; command: string }];
	mounted: [string];
}>();

const route = useRoute();
const locale = useI18n();

const executionHelpers = useExecutionHelpers();
const settingsStore = useSettingsStore();
const { getExecutionStatus } = useSelfHealingStatus();

const isAdvancedExecutionFilterEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.AdvancedExecutionFilters],
);
const isAnnotationEnabled = computed(() => isAdvancedExecutionFilterEnabled.value);

const workflowId = useInjectWorkflowId();

const hasPrivateCredentials = computed(() => props.execution.usedPrivateCredentials === true);
const retryExecutionActions = computed(() => [
	{
		id: 'current-workflow',
		label: locale.baseText('executionsList.retryWithCurrentVersion'),
		description: locale.baseText('executionsList.retryWithCurrentVersionDescription'),
	},
	{
		id: 'original-workflow',
		label: locale.baseText('executionsList.retryWithOriginalVersion'),
		description: locale.baseText('executionsList.retryWithOriginalVersionDescription'),
	},
]);
const executionUIDetails = computed<IExecutionUIData>(() =>
	executionHelpers.getUIDetails(props.execution),
);
const isActive = computed(() => props.execution.id === route.params.executionId);
// Only the execution details include the requester. Never load details just for a card.
const starter = computed(() => {
	const { id, runBy, mode } = props.execution;
	const dataId = createExecutionDataId(id);
	if (runBy?.kind === 'agent' && hasExecutionDataStore(dataId)) {
		const detail = useExecutionDataStore(dataId).execution?.runBy;
		if (detail?.kind === 'agent' && detail.agent.requestedBy) return detail;
	}
	return executionStarter(runBy, mode);
});
const isRetriable = computed(() => executionHelpers.isExecutionRetriable(props.execution));
const fixOutcome = computed(() => getExecutionStatus(props.execution.id)?.outcome);

onMounted(() => {
	emit('mounted', props.execution.id);
});

function onRetryMenuItemSelect(action: string): void {
	emit('retryExecution', { execution: props.execution, command: action });
}
</script>

<template>
	<div
		:class="{
			['execution-card']: true,
			[$style.WorkflowExecutionsCard]: true,
			[$style.active]: isActive,
			[$style[executionUIDetails.name]]: true,
			[$style.highlight]: highlight,
			[$style.showGap]: showGap,
		}"
	>
		<RouterLink
			:class="$style.executionLink"
			:to="{
				name: VIEWS.EXECUTION_PREVIEW,
				params: { workflowId: workflowId, executionId: execution.id },
				query: route.query,
			}"
			:data-test-execution-status="executionUIDetails.name"
		>
			<div :class="$style.description">
				<div :class="$style.title">
					<N8nText
						v-if="executionUIDetails.name === 'new'"
						color="text-dark"
						:bold="true"
						size="medium"
						data-test-id="execution-time"
					>
						{{ toDayMonth(executionUIDetails.createdAt) }} -
						{{ locale.baseText('executionDetails.startingSoon') }}
					</N8nText>
					<N8nText
						v-else
						color="text-dark"
						:bold="true"
						size="medium"
						data-test-id="execution-time"
					>
						{{ executionUIDetails.startTime }}
					</N8nText>
					<EngineBadge
						:engine="getExecutionEngine(execution.id)"
						data-test-id="execution-engine-badge"
					/>
					<N8nIcon
						v-if="isAnnotationEnabled && execution.annotation?.vote"
						:class="[$style.ratingIcon, $style[execution.annotation.vote]]"
						:icon="execution.annotation.vote === 'up' ? 'thumbs-up' : 'thumbs-down'"
						size="small"
						data-test-id="execution-card-vote"
					/>
				</div>
				<div :class="$style.executionStatus">
					<N8nSpinner
						v-if="executionUIDetails.name === 'running'"
						size="small"
						:class="[$style.spinner, 'mr-4xs']"
					/>
					<N8nText :class="$style.statusLabel" size="small">{{ executionUIDetails.label }}</N8nText>
					{{ ' ' }}
					<N8nText
						v-if="executionUIDetails.name === 'running' && !execution.stoppedAt"
						:color="isActive ? 'text-dark' : 'text-base'"
						size="small"
						data-test-id="execution-time-in-status"
					>
						{{ locale.baseText('executionDetails.runningTimeRunning') }}
						<!-- Just here to make typescript happy, since `startedAt` will always be defined for running executions -->
						<ExecutionsTime :start-time="execution.startedAt ?? execution.createdAt" />
					</N8nText>
					<N8nText
						v-if="executionUIDetails.name === 'new' && execution.createdAt"
						:color="isActive ? 'text-dark' : 'text-base'"
						size="small"
					>
						<span
							>{{ locale.baseText('executionDetails.at') }} {{ toTime(execution.createdAt) }}</span
						>
					</N8nText>
					<N8nText
						v-else-if="executionUIDetails.runningTime !== ''"
						:color="isActive ? 'text-dark' : 'text-base'"
						size="small"
					>
						{{
							locale.baseText('executionDetails.runningTimeFinished', {
								interpolate: { time: executionUIDetails?.runningTime },
							})
						}}
					</N8nText>
				</div>
				<N8nBadge
					v-if="fixOutcome"
					:class="$style.fixReady"
					data-test-id="execution-self-healing-badge"
				>
					{{ getSelfHealingBadgeLabel(fixOutcome) }}
				</N8nBadge>
				<div v-if="execution.mode === 'retry'">
					<N8nText :color="isActive ? 'text-dark' : 'text-base'" size="small">
						{{ locale.baseText('executionDetails.retry') }} #{{ execution.retryOf }}
					</N8nText>
				</div>
				<N8nTags
					v-if="isAnnotationEnabled && executionUIDetails.tags.length > 0"
					:class="$style.tags"
					:tags="executionUIDetails.tags"
					:clickable="false"
				/>
			</div>
			<div :class="$style.icons">
				<N8nActionDropdown
					v-if="isRetriable"
					:class="[$style.icon, $style.retry]"
					:items="retryExecutionActions"
					:disabled="!workflowPermissions.execute"
					activator-icon="redo-2"
					placement="bottom-end"
					data-test-id="retry-execution-button"
					@select="onRetryMenuItemSelect"
				>
					<template #menuItem="item">
						<div :class="$style.retryMenuItem">
							<N8nText size="small" color="text-dark" bold>{{ item.label }}</N8nText>
							<N8nText size="xsmall" color="text-light">{{ item.description }}</N8nText>
						</div>
					</template>
				</N8nActionDropdown>
				<PrivateCredentialIcon
					v-if="hasPrivateCredentials"
					:class="$style.icon"
					:tooltip-text="locale.baseText('executions.privateCredential.tooltip')"
					data-test-id="execution-card-private-credential"
				/>
				<N8nTooltip v-if="execution.mode === 'manual'" placement="top">
					<template #content>
						<span>{{ locale.baseText('executionsList.test') }}</span>
					</template>
					<N8nIcon :class="[$style.icon, $style.manual]" icon="flask-conical" />
				</N8nTooltip>
				<N8nTooltip v-if="execution.mode === 'evaluation'" placement="top">
					<template #content>
						<span>{{ locale.baseText('executionsList.evaluation') }}</span>
					</template>
					<N8nIcon :class="[$style.icon, $style.evaluation]" icon="check-check" />
				</N8nTooltip>
				<ExecutionRunBy
					v-if="starter"
					:run-by="starter"
					variant="avatar"
					data-test-id="execution-card-run-by"
				/>
			</div>
		</RouterLink>
	</div>
</template>

<style module lang="scss">
@use '@/app/css/variables' as *;

.WorkflowExecutionsCard {
	--execution-list-item--color--background: var(--execution-card--color--background);
	--execution-list-item--color--background--highlight: var(--color--warning--tint-1);

	display: flex;
	flex-direction: column;
	padding-right: var(--spacing--md);

	&.active {
		border-left: var(--spacing--4xs) var(--border-style) transparent !important;

		.executionStatus {
			color: var(--color--text--shade-1) !important;
		}
	}

	&:hover,
	&.active {
		.executionLink {
			--execution-list-item--color--background: var(--execution-card--color--background--hover);
		}
	}

	&.new,
	&.running {
		.spinner {
			position: relative;
			top: 1px;
		}
		&,
		& .executionLink {
			border-left: var(--spacing--4xs) var(--border-style)
				var(--execution-card--border-color--running);
		}
		.statusLabel,
		.spinner {
			color: var(--color--warning);
		}
	}

	&.success {
		&,
		& .executionLink {
			border-left: var(--spacing--4xs) var(--border-style)
				var(--execution-card--border-color--success);
		}
	}

	&.new {
		&,
		& .executionLink {
			border-left: var(--spacing--4xs) var(--border-style)
				var(--execution-card--border-color--waiting);
		}
		.statusLabel {
			color: var(--execution-card--color--text--waiting);
		}
	}

	&.waiting {
		&,
		& .executionLink {
			border-left: var(--spacing--4xs) var(--border-style)
				var(--execution-card--border-color--waiting);
		}
		.statusLabel {
			color: var(--color--secondary);
		}
	}

	&.error {
		&,
		& .executionLink {
			border-left: var(--spacing--4xs) var(--border-style)
				var(--execution-card--border-color--error);
		}
		.statusLabel {
			color: var(--color--danger);
		}
	}

	&.unknown {
		&,
		& .executionLink {
			border-left: var(--spacing--4xs) var(--border-style)
				var(--execution-card--border-color--unknown);
		}
	}

	.ratingIcon {
		&.up {
			color: var(--color--success);
		}
		&.down {
			color: var(--color--danger);
		}
	}
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-height: var(--execution-card--title--height);
}

.tags {
	margin-top: var(--spacing--2xs);
}

.executionLink {
	--execution-card--title--height: var(--spacing--md);

	background: var(--execution-list-item--color--background);
	display: flex;
	width: 100%;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	justify-content: space-between;
	color: var(--color--text);
	font-size: var(--font-size--xs);
	padding: var(--spacing--xs);
	padding-right: var(--spacing--sm);
	position: relative;
	left: calc(
		-1 * var(--spacing--4xs)
	); // Hide link border under card border so it's not visible when not hovered

	&:active {
		.icon,
		.statusLabel {
			color: var(--color--text);
		}
	}
}

.description {
	min-width: 0;
}

.fixReady {
	margin-top: var(--spacing--4xs);
}

.icons {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
	height: var(--execution-card--title--height);
	min-width: calc(2 * var(--font-size--sm) + var(--spacing--2xs));
	flex-shrink: 0;
}

.icon {
	font-size: var(--font-size--sm);
	width: var(--font-size--sm);
	flex-shrink: 0;
	display: inline-flex;
	align-items: center;
	justify-content: center;

	&.retry {
		width: var(--height--md);

		svg {
			color: var(--color--primary);
		}
	}

	&.manual {
		position: relative;
		top: 1px;
	}
}

.retryMenuItem {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.showGap {
	margin-bottom: var(--spacing--2xs);
	.executionLink {
		border-bottom: 1px solid var(--color--foreground--shade-1);
	}
}
</style>
