<script setup lang="ts">
import { computed, nextTick, ref, toValue, watch } from 'vue';
import type {
	AddColumnResponse,
	DataTableColumnCreatePayload,
	DataTableColumnType,
} from '@/features/core/dataTable/dataTable.types';
import { DATA_TABLE_COLUMN_TYPES } from '@/features/core/dataTable/dataTable.types';
import { useI18n } from '@n8n/i18n';
import { useDataTableTypes } from '@/features/core/dataTable/composables/useDataTableTypes';
import { COLUMN_NAME_REGEX, MAX_COLUMN_NAME_LENGTH } from '@/features/core/dataTable/constants';
import { isDataTableColumnType } from '@/features/core/dataTable/typeGuards';
import { useDebounce } from '@n8n/composables/useDebounce';

import {
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nPopover,
	N8nSelect2,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
type FormError = {
	message?: string;
	description?: string;
};

const props = withDefaults(
	defineProps<{
		// the params key is needed so that we can pass this directly to ag-grid as column
		params: {
			onAddColumn: (column: DataTableColumnCreatePayload) => Promise<AddColumnResponse>;
			disabled?: boolean | (() => boolean);
			disabledTooltip?: string | (() => string | undefined);
		};
		popoverId?: string;
		useTextTrigger?: boolean;
		disabled?: boolean;
		/** Shown instead of the default label while the button is disabled. */
		disabledTooltip?: string;
	}>(),
	{
		disabled: false,
	},
);

// Use disabled from params if available (when used as AG Grid header), otherwise use prop
const isDisabled = computed(() => toValue(props.params?.disabled ?? props.disabled));

const disabledTooltip = computed(() =>
	toValue(props.params?.disabledTooltip ?? props.disabledTooltip),
);

const i18n = useI18n();

const tooltipContent = computed(() =>
	isDisabled.value && disabledTooltip.value
		? disabledTooltip.value
		: i18n.baseText('dataTable.addColumn.label'),
);
const { getIconForType } = useDataTableTypes();
const { debounce } = useDebounce();

const nameInputRef = ref<HTMLInputElement | null>(null);

const columnName = ref('');
const columnType = ref<DataTableColumnType>('string');

const columnTypes: DataTableColumnType[] = [...DATA_TABLE_COLUMN_TYPES];

const error = ref<FormError | null>(null);

// Handling popover state manually to prevent it closing when interacting with dropdown
const popoverOpen = ref(false);
const isSelectOpen = ref(false);

watch(isDisabled, (disabled) => {
	if (disabled) {
		isSelectOpen.value = false;
		popoverOpen.value = false;
	}
});

const popoverId = computed(() => props.popoverId ?? 'add-column-popover');

const columnTypeOptions = computed(() => {
	// Renaming 'date' to 'datetime' but only in UI label
	// we still want to use 'date' as value so nothing breaks
	return columnTypes.map((type) => ({
		label: type === 'date' ? 'datetime' : type,
		value: type,
	}));
});

const onAddButtonClicked = async () => {
	if (isDisabled.value) return;
	validateName();
	if (!columnName.value || !columnType.value || error.value) {
		return;
	}
	const response = await props.params.onAddColumn({
		name: columnName.value,
		type: columnType.value,
	});

	if (!response.success) {
		let errorMessage = i18n.baseText('dataTable.addColumn.error');
		let errorDescription = response.errorMessage;
		// Provide custom error message for conflict (column already exists)
		if (response.httpStatus === 409) {
			errorMessage = i18n.baseText('dataTable.column.alreadyExistsError', {
				interpolate: { name: columnName.value },
			});
			errorDescription = response.errorMessage?.includes('system')
				? i18n.baseText('dataTable.addColumn.systemColumnDescription')
				: response.errorMessage?.includes('testing')
					? i18n.baseText('dataTable.addColumn.testingColumnDescription')
					: i18n.baseText('dataTable.addColumn.alreadyExistsDescription');
		}
		error.value = {
			message: errorMessage,
			description: errorDescription,
		};

		return;
	}
	columnName.value = '';
	columnType.value = 'string';
	popoverOpen.value = false;
};

const handlePopoverOpenChange = async (open: boolean) => {
	if (open && isDisabled.value) return;

	// Don't close the popover if the select is open
	if (!open && isSelectOpen.value) {
		return;
	}
	popoverOpen.value = open;
	// Reset error state and focus name input when opening popover
	if (open) {
		error.value = null;
		await nextTick(() => {
			nameInputRef.value?.focus();
		});
	}
};

const validateName = () => {
	if (error.value) {
		error.value = null;
	}
	if (columnName.value && !COLUMN_NAME_REGEX.test(columnName.value)) {
		error.value = {
			message: i18n.baseText('dataTable.addColumn.invalidName.error'),
			description: i18n.baseText('dataTable.addColumn.invalidName.description'),
		};
	}
};

const onInput = debounce(validateName, { debounceTime: 100 });

function onColumnTypeChange(value: string | number | undefined) {
	if (isDataTableColumnType(value)) {
		columnType.value = value;
	}
}

function iconForColumnType(value: string | number) {
	return getIconForType(isDataTableColumnType(value) ? value : 'string');
}

function onSelectOpenChange(open: boolean) {
	isSelectOpen.value = open;
}
</script>

<template>
	<div class="add-column-header-component-wrapper">
		<N8nPopover
			:id="popoverId"
			:open="popoverOpen"
			:popper-options="{ strategy: 'fixed' }"
			:show-arrow="false"
			@update:open="handlePopoverOpenChange"
		>
			<template #trigger>
				<N8nTooltip as-child :disabled="popoverOpen">
					<template #content>{{ tooltipContent }}</template>
					<template v-if="props.useTextTrigger">
						<N8nButton
							variant="outline"
							data-test-id="data-table-add-column-trigger-button"
							:disabled="isDisabled"
							:focusable-when-disabled="!!disabledTooltip"
						>
							{{ i18n.baseText('dataTable.addColumn.label') }}
						</N8nButton>
					</template>
					<template v-else>
						<N8nIconButton
							variant="ghost"
							data-test-id="data-table-add-column-trigger-button"
							icon="plus"
							:aria-label="i18n.baseText('dataTable.addColumn.label')"
							:disabled="isDisabled"
							:focusable-when-disabled="!!disabledTooltip"
						/>
					</template>
				</N8nTooltip>
			</template>
			<template #content>
				<div class="add-ds-column-header-popover-content" data-test-id="add-column-popover-content">
					<div class="popover-body">
						<N8nInputLabel
							:label="i18n.baseText('dataTable.addColumn.nameInput.label')"
							:required="true"
							:class="error ? '' : 'mb-s'"
						>
							<N8nInput
								ref="nameInputRef"
								v-model="columnName"
								:placeholder="i18n.baseText('dataTable.addColumn.nameInput.placeholder')"
								:maxlength="MAX_COLUMN_NAME_LENGTH"
								data-test-id="add-column-name-input"
								@keyup.enter="onAddButtonClicked"
								@input="onInput"
							/>
							<div v-if="error" class="error-message">
								<N8nText v-if="error.message" size="small" color="danger" tag="span">
									{{ error.message }}
								</N8nText>
								<N8nTooltip
									:content="error.description"
									placement="top"
									:disabled="!error.description"
								>
									<N8nIcon
										icon="circle-help"
										size="small"
										class="error-tooltip"
										color="text-base"
										data-test-id="add-column-error-help-icon"
									/>
								</N8nTooltip>
							</div>
						</N8nInputLabel>
						<N8nInputLabel
							:label="i18n.baseText('dataTable.addColumn.typeInput.label')"
							:required="true"
							class="type-label"
						>
							<N8nSelect2
								:model-value="columnType"
								:items="columnTypeOptions"
								size="large"
								class="add-column-type-select"
								data-test-id="add-column-type-select"
								@update:model-value="onColumnTypeChange"
								@update:open="onSelectOpenChange"
							>
								<template #item-leading="{ item, ui }">
									<N8nIcon :class="ui.class" :icon="iconForColumnType(item.value)" />
								</template>
							</N8nSelect2>
						</N8nInputLabel>
						<N8nButton
							variant="solid"
							data-test-id="data-table-add-column-submit-button"
							class="mt-m"
							size="large"
							:disabled="!columnName || !columnType || !!error"
							@click="onAddButtonClicked"
						>
							{{ i18n.baseText('dataTable.addColumn.label') }}
						</N8nButton>
					</div>
				</div>
			</template>
		</N8nPopover>
	</div>
</template>

<style lang="scss">
.add-ds-column-header-popover-content {
	display: flex;
	flex-direction: column;
	width: 300px;

	.popover-header {
		padding: var(--spacing--2xs);
		border-bottom: var(--border);
	}

	.popover-body {
		padding: var(--spacing--xs);
		display: flex;
		flex-direction: column;
		gap: var(--spacing--xs);
	}

	.error-message {
		display: flex;
		align-items: center;
		gap: var(--spacing--4xs);
		color: var(--color--text--danger);
	}

	.error-tooltip {
		cursor: pointer;
	}
}

.add-column-type-select {
	width: 100%;
}
</style>
