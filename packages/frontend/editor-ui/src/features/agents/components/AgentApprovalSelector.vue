<script setup lang="ts">
/**
 * Mode picker plus tag list for a human-in-the-loop approval selection.
 * Shared by MCP servers, whose entries are tool names, and channels, whose
 * entries are action names.
 *
 * The caller owns where the entries come from: MCP fetches them from the
 * server, a channel takes them from the integration catalog.
 */
import { computed, ref, watch } from 'vue';
import { N8nCombobox, N8nSelect2, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { AgentApproval } from '@n8n/api-types';

export type ApprovalMode = 'disabled' | 'global' | 'selected';

export interface ApprovalEntryOption {
	label: string;
	value: string;
}

const props = defineProps<{
	modelValue?: AgentApproval;
	options: ApprovalEntryOption[];
	label: string;
	hint?: string;
	placeholder: string;
	testIdPrefix: string;
	loading?: boolean;
	/** Already-translated message shown below the tag list. */
	error?: string | null;
	/** Show only the entry picker when a separate toggle controls approval. */
	selectionOnly?: boolean;
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:modelValue': [value: AgentApproval | undefined];
	'update:valid': [valid: boolean];
	'update:mode': [mode: ApprovalMode];
}>();

const i18n = useI18n();

const approvalMode = ref<ApprovalMode>('disabled');
const selectedEntries = ref<string[]>([]);

const modeOptions = computed(() => [
	{ label: i18n.baseText('agents.toolConfig.mcpApproval.disabled'), value: 'disabled' as const },
	{ label: i18n.baseText('agents.toolConfig.mcpApproval.askAll'), value: 'global' as const },
	{
		label: i18n.baseText('agents.toolConfig.mcpApproval.askSelected'),
		value: 'selected' as const,
	},
]);

const displayedEntries = computed(() =>
	props.selectionOnly && approvalMode.value === 'global'
		? props.options.map((option) => option.value)
		: selectedEntries.value,
);

const isValid = computed(
	() => approvalMode.value !== 'selected' || selectedEntries.value.length > 0,
);

watch(
	() => props.modelValue,
	(approval) => {
		if (!approval) {
			approvalMode.value = 'disabled';
			selectedEntries.value = [];
			return;
		}

		approvalMode.value = approval.mode;
		selectedEntries.value = approval.mode === 'selected' ? approval.tools : [];
	},
	{ immediate: true },
);

watch(isValid, (valid) => emit('update:valid', valid), { immediate: true });

// Drop selections the caller no longer offers. An empty list means the entries
// have not arrived yet, which must not wipe a saved selection. Watching
// modelValue alongside options covers a saved value that already holds stale
// entries when the options are populated at mount.
watch(
	[() => props.modelValue, () => props.options],
	([, options]) => {
		if (approvalMode.value !== 'selected' || options.length === 0) return;

		const available = new Set(options.map((option) => option.value));
		const pruned = selectedEntries.value.filter((entry) => available.has(entry));
		if (pruned.length !== selectedEntries.value.length) {
			selectedEntries.value = pruned;
			emitApproval();
		}
	},
	{ immediate: true },
);

function toStringArray(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === 'string')
		: [];
}

function toApprovalMode(value: unknown): ApprovalMode {
	return value === 'global' || value === 'selected' ? value : 'disabled';
}

function hasSameEntries(left: readonly string[], right: readonly string[]): boolean {
	const leftSet = new Set(left);
	const rightSet = new Set(right);
	return leftSet.size === rightSet.size && left.every((entry) => rightSet.has(entry));
}

function emitApproval() {
	if (approvalMode.value === 'global') {
		emit('update:modelValue', { mode: 'global' });
		return;
	}

	if (approvalMode.value === 'selected') {
		emit('update:modelValue', { mode: 'selected', tools: selectedEntries.value });
		return;
	}

	emit('update:modelValue', undefined);
}

function handleModeUpdate(value: string | number | undefined) {
	approvalMode.value = toApprovalMode(value);
	emitApproval();
	emit('update:mode', approvalMode.value);
}

function handleSelectedUpdate(value: string | string[] | undefined) {
	// A typed tag is not a tool. Keep a name the caller offers, or one that is
	// already selected while the option list is still empty. A typed comma can
	// repeat the displayed list plus that tag, or move a duplicate tag to the
	// end. When the filtered list has the same entries, keep the mode and do
	// not emit.
	const offered = new Set(props.options.map((option) => option.value));
	const kept = new Set(selectedEntries.value);
	const nextEntries = toStringArray(value).filter((entry) => offered.has(entry) || kept.has(entry));
	if (hasSameEntries(nextEntries, displayedEntries.value)) return;

	selectedEntries.value = nextEntries;
	if (props.selectionOnly) approvalMode.value = 'selected';
	emitApproval();
}
</script>

<template>
	<div :class="[$style.approvalRow, { [$style.selectionOnly]: props.selectionOnly }]">
		<div :class="$style.approvalText">
			<N8nText tag="label" :for="`${props.testIdPrefix}-tools`" size="small" :bold="true">
				{{ props.label }}
			</N8nText>
			<N8nText v-if="props.hint" size="small" color="text-light">{{ props.hint }}</N8nText>
		</div>

		<div v-if="!props.selectionOnly" :class="$style.controls">
			<div :class="$style.modeSelect">
				<N8nSelect2
					:model-value="approvalMode"
					:items="modeOptions"
					:disabled="props.disabled"
					size="small"
					:data-test-id="`${props.testIdPrefix}-mode`"
					@update:model-value="handleModeUpdate"
				/>
			</div>
			<slot name="controls" :mode="approvalMode" />
		</div>

		<N8nCombobox
			v-if="props.selectionOnly || approvalMode === 'selected'"
			:id="`${props.testIdPrefix}-tools`"
			:model-value="displayedEntries"
			:items="props.options"
			multiple
			:disabled="props.disabled"
			:size="props.selectionOnly ? 'medium' : 'small'"
			:teleported="!props.selectionOnly"
			:aria-label="props.label"
			:loading="props.loading"
			:placeholder="props.placeholder"
			:data-test-id="`${props.testIdPrefix}-tools`"
			@update:model-value="handleSelectedUpdate"
		/>

		<N8nText v-if="props.error && approvalMode === 'selected'" size="xsmall" color="danger">
			{{ props.error }}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
.approvalRow {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-top: var(--spacing--2xs);
	margin-right: var(--spacing--lg);
}

.approvalText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.selectionOnly {
	padding-top: 0;
	margin-right: 0;
}

.controls {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.modeSelect {
	width: 180px;
}
</style>
