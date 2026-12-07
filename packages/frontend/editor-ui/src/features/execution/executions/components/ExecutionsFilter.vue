<script lang="ts" setup>
import AnnotationTagsDropdown from '@/features/shared/tags/components/AnnotationTagsDropdown.ee.vue';
import { useDebounce } from '@n8n/composables/useDebounce';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { EnterpriseEditionFeature } from '@/app/constants';
import type { IWorkflowDb, IWorkflowShortResponse } from '@/Interface';
import type { ExecutionFilterMetadata, ExecutionFilterType } from '../executions.types';
import { WORKFLOW_ENGINE_TYPES, type WorkflowEngineType } from 'n8n-workflow';
import { i18n as locale } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { isEmpty } from '@/app/utils/typesUtils';
import { computed, onBeforeMount, reactive, ref, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import cloneDeep from 'lodash/cloneDeep';

import { ElDatePicker } from 'element-plus';
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nCombobox2,
	N8nIcon,
	N8nInput,
	N8nPopover,
	N8nSelect2,
	N8nTooltip,
} from '@n8n/design-system';

export type ExecutionFilterProps = {
	initialFilters?: ExecutionFilterType;
	workflows?: Array<IWorkflowDb | IWorkflowShortResponse>;
	workflowId?: string;
	popoverSide?: 'top' | 'right' | 'bottom' | 'left';
	popoverAlign?: 'start' | 'center' | 'end';
	teleported?: boolean;
};

const DATE_TIME_MASK = 'YYYY-MM-DD HH:mm';

const settingsStore = useSettingsStore();
const rootStore = useRootStore();
const { debounce } = useDebounce();

const telemetry = useTelemetry();
const pageRedirectionHelper = usePageRedirectionHelper();

const props = withDefaults(defineProps<ExecutionFilterProps>(), {
	workflows: () => [] as Array<IWorkflowDb | IWorkflowShortResponse>,
	popoverSide: 'bottom',
	popoverAlign: 'center',
	teleported: true,
});
const emit = defineEmits<{
	filterChanged: [value: ExecutionFilterType];
}>();
const debouncedEmit = debounce(emit, {
	debounceTime: 500,
});

const isCustomDataFilterTracked = ref(false);
const isAdvancedExecutionFilterEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.AdvancedExecutionFilters],
);
const isAnnotationFiltersEnabled = computed(() => isAdvancedExecutionFilterEnabled.value);

const getDefaultFilter = (): ExecutionFilterType => ({
	status: 'all',
	workflowId: 'all',
	annotationTags: [],
	startDate: '',
	endDate: '',
	metadata: [{ key: '', value: '', exactMatch: false }],
	vote: 'all',
	workflowVersionId: 'all',
	engine: 'all',
});
// Copy, so nested edits do not change the caller's filters before this component emits them.
const filter = reactive({ ...getDefaultFilter(), ...cloneDeep(props.initialFilters) });

type ExecutionVersion = { versionId: string; name: string | null; createdAt: string };
const workflowVersions = ref<ExecutionVersion[]>([]);
const isLoadingVersions = ref(false);
const hasFetchedVersions = ref(false);

const versionFilterOptions = computed(() => {
	const options: Array<{ id: string; name: string }> = [
		{ id: 'all', name: locale.baseText('executionsFilter.version.all') },
	];
	for (const version of workflowVersions.value) {
		const name = version.name ?? locale.baseText('executionDetails.versionAutosave');
		const { date, time } = convertToDisplayDate(version.createdAt);
		options.push({
			id: version.versionId,
			name: locale.baseText('executionsFilter.version.label', {
				interpolate: { name, date: `${date} ${time}` },
			}),
		});
	}
	return options;
});

function fetchVersions() {
	const workflowId = props.workflowId;
	if (!workflowId || hasFetchedVersions.value || isLoadingVersions.value) return;
	isLoadingVersions.value = true;
	void makeRestApiRequest<ExecutionVersion[]>(
		rootStore.restApiContext,
		'GET',
		`/executions/versions/${workflowId}`,
	)
		.then((versions) => {
			workflowVersions.value = versions;
			hasFetchedVersions.value = true;
		})
		.catch(() => {
			// silently ignore — versions may not be available
		})
		.finally(() => {
			isLoadingVersions.value = false;
		});
}

// Deep watcher to emit filterChanged events with debouncing for date fields only
watch(
	filter,
	(newFilter) => {
		// Use debounced emit if filter contains date changes to prevent rapid API calls
		if (newFilter.startDate || newFilter.endDate) {
			debouncedEmit('filterChanged', newFilter);
		} else {
			emit('filterChanged', newFilter);
		}
	},
	{ deep: true, immediate: false },
);

const statuses = computed(() => [
	{ id: 'all', name: locale.baseText('executionsList.anyStatus') },
	{ id: 'error', name: locale.baseText('executionsList.error') },
	{ id: 'canceled', name: locale.baseText('executionsList.canceled') },
	{ id: 'new', name: locale.baseText('executionsList.new') },
	{ id: 'running', name: locale.baseText('executionsList.running') },
	{ id: 'success', name: locale.baseText('executionsList.success') },
	{ id: 'waiting', name: locale.baseText('executionsList.waiting') },
]);

const engineFilterOptions = computed<Array<{ id: 'all' | WorkflowEngineType; name: string }>>(
	() => [
		{ id: 'all', name: locale.baseText('executionsFilter.engine.all') },
		...WORKFLOW_ENGINE_TYPES.map((engine) => ({
			id: engine,
			name: locale.baseText('generic.engine', { interpolate: { engine } }),
		})),
	],
);

const voteFilterOptions = computed(() => [
	{ id: 'all', name: locale.baseText('executionsFilter.annotation.rating.all') },
	{ id: 'up', name: locale.baseText('executionsFilter.annotation.rating.good') },
	{ id: 'down', name: locale.baseText('executionsFilter.annotation.rating.bad') },
]);

const workflowItems = computed(() =>
	props.workflows.map((item) => ({
		value: item.id,
		label: item.name || item.id,
	})),
);

const statusItems = computed(() =>
	statuses.value.map((item) => ({ value: item.id, label: item.name })),
);

const engineItems = computed(() =>
	engineFilterOptions.value.map((item) => ({ value: item.id, label: item.name })),
);

const versionItems = computed(() =>
	versionFilterOptions.value.map((item) => ({ value: item.id, label: item.name })),
);

const voteItems = computed(() =>
	voteFilterOptions.value.map((item) => ({ value: item.id, label: item.name })),
);

function onWorkflowFilter(value: unknown) {
	if (typeof value !== 'string') return;
	filter.workflowId = value;
}

function onStatusFilter(value: unknown) {
	if (typeof value !== 'string') return;
	filter.status = value;
}

function onEngineFilter(value: unknown) {
	if (value === 'all' || value === 'v1' || value === 'v2') {
		filter.engine = value;
	}
}

function onVersionFilter(value: unknown) {
	if (typeof value !== 'string') return;
	filter.workflowVersionId = value;
}

function onVoteFilter(value: unknown) {
	if (value === 'all' || value === 'up' || value === 'down') {
		filter.vote = value;
	}
}

const countSelectedFilterProps = computed(() => {
	const nonDefaultFilters = [
		filter.status !== 'all',
		filter.workflowId !== 'all' && props.workflows.length,
		!isEmpty(filter.annotationTags),
		filter.vote !== 'all',
		filter.workflowVersionId !== 'all',
		filter.engine !== 'all',
		!isEmpty(filter.metadata),
		!!filter.startDate,
		!!filter.endDate,
	].filter(Boolean);

	return nonDefaultFilters.length;
});

// vModel.metadata is a text input and needs a debounced emit to avoid too many requests
// We use the :value and @input combo instead of v-model with this event listener
const onFilterMetaChange = <K extends keyof ExecutionFilterMetadata>(
	index: number,
	prop: K,
	value: ExecutionFilterMetadata[K],
) => {
	if (!filter.metadata[index]) {
		filter.metadata[index] = {
			key: '',
			value: '',
			exactMatch: false,
		};
	}
	filter.metadata[index][prop] = value;

	if (!isCustomDataFilterTracked.value) {
		telemetry.track('User filtered executions with custom data');
		isCustomDataFilterTracked.value = true;
	}

	debouncedEmit('filterChanged', filter);
};

// Can't use v-model on TagsDropdown component and thus vModel.annotationTags is useless
// We just emit the updated filter
const onAnnotationTagsChange = () => {
	emit('filterChanged', filter);
};

const onFilterReset = () => {
	Object.assign(filter, getDefaultFilter());
};

const goToUpgrade = () => {
	void pageRedirectionHelper.goToUpgrade('custom-data-filter', 'upgrade-custom-data-filter');
};

const onExactMatchChange = (e: string | number | boolean) => {
	if (typeof e === 'boolean') {
		onFilterMetaChange(0, 'exactMatch', e);
	}
};

onBeforeMount(() => {
	isCustomDataFilterTracked.value = false;
});
</script>
<template>
	<N8nPopover
		:side="props.popoverSide"
		:align="props.popoverAlign"
		position-strategy="absolute"
		width="440px"
		show-arrow
		@update:open="$event && fetchVersions()"
	>
		<template #trigger>
			<N8nButton
				variant="outline"
				iconOnly
				icon="funnel"
				size="medium"
				:aria-label="locale.baseText('forms.resourceFiltersDropdown.filters')"
				:active="!!countSelectedFilterProps"
				data-test-id="executions-filter-button"
				:class="$style.filterButton"
			>
				<template v-if="!!countSelectedFilterProps" #default>
					<N8nBadge
						variant="primary"
						class="mr-4xs"
						data-test-id="execution-filter-badge"
						:class="$style.filterBadge"
					>
						{{ countSelectedFilterProps }}
					</N8nBadge>
				</template>
			</N8nButton>
		</template>
		<template #content>
			<div :class="$style.form" data-test-id="execution-filter-form">
				<div v-if="workflows && workflows.length > 0" :class="$style.group">
					<label for="execution-filter-workflows">{{ locale.baseText('workflows.heading') }}</label>
					<N8nCombobox2
						id="execution-filter-workflows"
						:model-value="filter.workflowId === 'all' ? undefined : filter.workflowId"
						:items="workflowItems"
						:placeholder="locale.baseText('executionsFilter.selectWorkflow')"
						data-test-id="executions-filter-workflows-select"
						:teleported="teleported"
						@update:model-value="onWorkflowFilter"
					/>
				</div>
				<div :class="$style.group">
					<label for="execution-filter-status">{{
						locale.baseText('executionsList.status')
					}}</label>
					<N8nSelect2
						id="execution-filter-status"
						:model-value="filter.status"
						:items="statusItems"
						:placeholder="locale.baseText('executionsFilter.selectStatus')"
						size="large"
						data-test-id="executions-filter-status-select"
						@update:model-value="onStatusFilter"
					/>
				</div>
				<div v-if="settingsStore.isEngineV2Enabled" :class="$style.group">
					<label for="execution-filter-engine">{{
						locale.baseText('executionsFilter.engine')
					}}</label>
					<N8nSelect2
						id="execution-filter-engine"
						:model-value="filter.engine"
						:items="engineItems"
						size="large"
						data-test-id="executions-filter-engine-select"
						@update:model-value="onEngineFilter"
					/>
				</div>
				<div :class="$style.group">
					<label for="execution-filter-start-date">{{
						locale.baseText('executionsFilter.start')
					}}</label>
					<div :class="$style.dates">
						<ElDatePicker
							id="execution-filter-start-date"
							v-model="filter.startDate"
							type="datetime"
							:teleported="teleported"
							:format="DATE_TIME_MASK"
							:placeholder="locale.baseText('executionsFilter.startDate')"
							data-test-id="executions-filter-start-date-picker"
						/>
						<span :class="$style.divider">to</span>
						<ElDatePicker
							id="execution-filter-end-date"
							v-model="filter.endDate"
							type="datetime"
							:teleported="teleported"
							:format="DATE_TIME_MASK"
							:placeholder="locale.baseText('executionsFilter.endDate')"
							data-test-id="executions-filter-end-date-picker"
						/>
					</div>
				</div>
				<div v-if="isAnnotationFiltersEnabled" :class="$style.group">
					<label for="execution-filter-annotation-tags">{{
						locale.baseText('executionsFilter.annotation.tags')
					}}</label>
					<AnnotationTagsDropdown
						id="execution-filter-annotation-tags"
						v-model="filter.annotationTags"
						:placeholder="locale.baseText('workflowOpen.filterWorkflows')"
						:create-enabled="false"
						data-test-id="executions-filter-annotation-tags-select"
						@update:model-value="onAnnotationTagsChange"
					/>
				</div>
				<div v-if="props.workflowId" :class="$style.group">
					<N8nTooltip placement="right">
						<template #content>
							{{ locale.baseText('executionsFilter.version.hint') }}
						</template>
						<span :class="[$style.label, $style.savedDataLabel]">
							<span>{{ locale.baseText('executionsFilter.version') }}</span>
							<N8nIcon :class="$style.tooltipIcon" icon="circle-help" size="medium" />
						</span>
					</N8nTooltip>
					<N8nTooltip
						:disabled="isLoadingVersions || versionFilterOptions.length > 1"
						placement="top"
					>
						<template #content>
							{{ locale.baseText('executionsFilter.version.noVersions') }}
						</template>
						<N8nCombobox2
							id="execution-filter-version"
							:model-value="filter.workflowVersionId"
							:items="versionItems"
							:placeholder="locale.baseText('executionsFilter.version.select')"
							:loading="isLoadingVersions"
							:disabled="isLoadingVersions || versionFilterOptions.length <= 1"
							data-test-id="executions-filter-version-select"
							:teleported="teleported"
							@update:model-value="onVersionFilter"
						/>
					</N8nTooltip>
				</div>
				<div v-if="isAnnotationFiltersEnabled" :class="$style.group">
					<label for="execution-filter-annotation-vote">{{
						locale.baseText('executionsFilter.annotation.rating')
					}}</label>
					<N8nSelect2
						id="execution-filter-annotation-vote"
						:model-value="filter.vote"
						:items="voteItems"
						:placeholder="locale.baseText('executionsFilter.annotation.selectVoteFilter')"
						size="large"
						data-test-id="executions-filter-annotation-vote-select"
						@update:model-value="onVoteFilter"
					/>
				</div>
				<div :class="$style.group">
					<N8nTooltip placement="right">
						<template #content>
							<I18nT tag="span" keypath="executionsFilter.customData.docsTooltip" scope="global" />
						</template>
						<span :class="[$style.label, $style.savedDataLabel]">
							<span>{{ locale.baseText('executionsFilter.savedData') }}</span>
							<N8nIcon :class="$style.tooltipIcon" icon="circle-help" size="medium" />
						</span>
					</N8nTooltip>
					<div :class="$style.subGroup">
						<label for="execution-filter-saved-data-key">{{
							locale.baseText('executionsFilter.savedDataKey')
						}}</label>
						<N8nTooltip :disabled="isAdvancedExecutionFilterEnabled" placement="top">
							<template #content>
								<I18nT tag="span" keypath="executionsFilter.customData.inputTooltip" scope="global">
									<template #link>
										<a
											href="#"
											data-test-id="executions-filter-view-plans-link"
											@click.prevent="goToUpgrade"
											>{{ locale.baseText('executionsFilter.customData.inputTooltip.link') }}</a
										>
									</template>
								</I18nT>
							</template>
							<N8nInput
								id="execution-filter-saved-data-key"
								name="execution-filter-saved-data-key"
								type="text"
								:disabled="!isAdvancedExecutionFilterEnabled"
								:placeholder="locale.baseText('executionsFilter.savedDataKeyPlaceholder')"
								:model-value="filter.metadata[0]?.key"
								data-test-id="execution-filter-saved-data-key-input"
								@update:model-value="onFilterMetaChange(0, 'key', $event)"
							/>
						</N8nTooltip>
						<div :class="$style.checkboxWrapper">
							<N8nTooltip :disabled="isAdvancedExecutionFilterEnabled" placement="top">
								<template #content>
									<I18nT
										tag="span"
										keypath="executionsFilter.customData.inputTooltip"
										scope="global"
									>
										<template #link>
											<a href="#" @click.prevent="goToUpgrade">{{
												locale.baseText('executionsFilter.customData.inputTooltip.link')
											}}</a>
										</template>
									</I18nT>
								</template>
								<N8nCheckbox
									:label="locale.baseText('executionsFilter.savedDataExactMatch')"
									:model-value="filter.metadata[0]?.exactMatch"
									:disabled="!isAdvancedExecutionFilterEnabled"
									data-test-id="execution-filter-saved-data-exact-match-checkbox"
									@update:model-value="onExactMatchChange"
								/>
							</N8nTooltip>
						</div>
						<label for="execution-filter-saved-data-value">{{
							locale.baseText('executionsFilter.savedDataValue')
						}}</label>
						<N8nTooltip :disabled="isAdvancedExecutionFilterEnabled" placement="top">
							<template #content>
								<I18nT tag="span" keypath="executionsFilter.customData.inputTooltip" scope="global">
									<template #link>
										<a href="#" @click.prevent="goToUpgrade">{{
											locale.baseText('executionsFilter.customData.inputTooltip.link')
										}}</a>
									</template>
								</I18nT>
							</template>
							<N8nInput
								id="execution-filter-saved-data-value"
								name="execution-filter-saved-data-value"
								type="text"
								:disabled="!isAdvancedExecutionFilterEnabled"
								:placeholder="locale.baseText('executionsFilter.savedDataValuePlaceholder')"
								:model-value="filter.metadata[0]?.value"
								data-test-id="execution-filter-saved-data-value-input"
								@update:model-value="onFilterMetaChange(0, 'value', $event)"
							/>
						</N8nTooltip>
					</div>
				</div>
				<N8nButton
					variant="ghost"
					v-if="!!countSelectedFilterProps"
					:class="$style.resetBtn"
					size="large"
					data-test-id="executions-filter-reset-button"
					@click="onFilterReset"
				>
					{{ locale.baseText('executionsFilter.reset') }}
				</N8nButton>
			</div>
		</template>
	</N8nPopover>
</template>
<style lang="scss" module>
.group {
	label,
	.label {
		display: inline-block;
		font-size: var(--font-size--2xs);
		margin: var(--spacing--sm) 0 var(--spacing--3xs);
		color: var(--color--text--shade-1);
	}
}

.label.savedDataLabel {
	display: flex;
	align-items: center;
	span {
		margin-right: var(--spacing--3xs);
	}
}

.subGroup {
	padding: 0 0 var(--spacing--xs) var(--spacing--sm);

	label,
	.label {
		font-size: var(--font-size--3xs);
		margin: var(--spacing--4xs) 0 var(--spacing--4xs);
	}

	.checkboxWrapper {
		margin-top: var(--spacing--sm);
		margin-bottom: var(--spacing--2xs);

		label {
			margin: 0;
		}
	}
}

.dates {
	display: flex;
	border: 1px solid var(--color--foreground);
	border-radius: var(--radius);
	white-space: nowrap;
	align-items: center;
}

.divider {
	padding: 0 var(--spacing--md);
	line-height: 100%;
}

.resetBtn {
	padding: 0;
	margin: var(--spacing--xs) 0 0;
}

.tooltipIcon {
	color: var(--color--text--tint-1);
}

.filterButton {
	position: relative;

	.filterBadge {
		position: absolute;
		top: 0;
		right: -4px;
		transform: translate(50%, -50%);
	}
}

// The popover scroll area clips its content, so keep the padding inside it. This leaves room
// for the focus rings of the full-width controls.
.form {
	padding: var(--spacing--sm);
}
</style>

<style lang="scss" scoped>
:deep(.el-date-editor) {
	input {
		height: 36px;
		border: 0;
		padding-right: 0;
	}

	.el-input__prefix {
		color: var(--color--foreground--shade-1);
	}

	&:last-of-type {
		input {
			padding-left: var(--spacing--2xs);
		}

		.el-input__prefix {
			display: none;
		}
	}
}
</style>
