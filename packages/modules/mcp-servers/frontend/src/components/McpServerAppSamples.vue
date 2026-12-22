<script setup lang="ts">
import type { McpServerApp, McpServerToolKind } from '@n8n/api-types';
import { N8nButton, N8nInput, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';
import { computed, ref, useId, watch } from 'vue';

import McpServerPanel from './McpServerPanel.vue';

type Samples = McpServerApp['samples'];
type Focusable = { focus: () => void };

// The sample data of an app, as one JSON object for each tool of the app. The preview shows the
// edits at once. Only Save writes them to the draft.
const props = defineProps<{
	/** The tools of the app, the entry tools first. */
	tools: Array<{ id: string; name: string; kind: McpServerToolKind; entry: boolean }>;
	/** The saved sample data, by tool name. */
	samples: Samples;
	canUpdate: boolean;
	saving: boolean;
	/** Reads the result of the last successful run of a workflow tool. `undefined` when there is none. */
	loadLastRun: (toolId: string) => Promise<Samples[string] | undefined>;
}>();

const emit = defineEmits<{
	/** The edited sample data while every field is valid, or `null` with no edit. */
	edit: [samples: Samples | null];
	save: [samples: Samples];
}>();

const i18n = useI18n();
const errorId = useId();
const texts = ref<Record<string, string>>({});
const inputs = new Map<string, Focusable>();

function format(sample: Samples[string] | undefined) {
	return sample === undefined ? '' : JSON.stringify(sample, null, 2);
}

/** An empty field means no sample. `null` means that the text is not a JSON object. */
function parse(text: string): Samples[string] | undefined | null {
	if (text.trim() === '') return undefined;
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : null;
	} catch {
		return null;
	}
}

function reset() {
	texts.value = Object.fromEntries(
		props.tools.map(({ name }) => [name, format(props.samples[name])]),
	);
}

const parsed = computed(() =>
	props.tools.map(({ name, entry }) => ({ name, entry, value: parse(texts.value[name] ?? '') })),
);
/** The fields that stop a save, with the text that says why. */
const errors = computed(() => {
	const result = new Map<string, string>();
	for (const { name, entry, value } of parsed.value) {
		if (value === null) {
			result.set(name, i18n.baseText('mcpServers.apps.samples.invalid'));
		} else if (entry && value === undefined) {
			// The preview opens with the sample of this tool, so the server does not save without it.
			result.set(name, i18n.baseText('mcpServers.apps.samples.required'));
		}
	}
	return result;
});
const dirty = computed(() =>
	props.tools.some(({ name }) => (texts.value[name] ?? '') !== format(props.samples[name])),
);
const edited = computed<Samples | null>(() => {
	if (errors.value.size > 0) return null;
	const samples = { ...props.samples };
	for (const { name, value } of parsed.value) {
		if (value) samples[name] = value;
		else delete samples[name];
	}
	return samples;
});

// A save, or a change by the Assistant, gives new saved data. It replaces the fields.
watch(() => JSON.stringify([props.tools, props.samples]), reset, { immediate: true });
watch([edited, dirty], ([samples, isDirty]) => {
	if (!isDirty) emit('edit', null);
	else if (samples) emit('edit', samples);
});

const loadingTool = ref<string | null>(null);

/** Puts the result of the last run in the field. Only Save writes it to the draft. */
async function fillFromLastRun({ id, name }: { id: string; name: string }) {
	loadingTool.value = name;
	try {
		const sample = await props.loadLastRun(id);
		if (sample) texts.value[name] = format(sample);
	} finally {
		loadingTool.value = null;
	}
}

function save() {
	if (!dirty.value || props.saving) return;
	if (edited.value) {
		emit('save', edited.value);
		return;
	}
	// Each field shows its error. Go to the first one that stops the save.
	const [firstInvalid] = errors.value.keys();
	inputs.get(firstInvalid)?.focus();
}

function setInput(name: string, input: unknown) {
	if (isRecord(input) && typeof input.focus === 'function') {
		inputs.set(name, input as Focusable);
	} else {
		inputs.delete(name);
	}
}

defineExpose({
	focus: (toolName: string) => inputs.get(toolName)?.focus(),
});
</script>

<template>
	<McpServerPanel
		:header="i18n.baseText('mcpServers.apps.samples')"
		:description="i18n.baseText('mcpServers.apps.samples.description')"
		data-test-id="mcp-app-samples"
	>
		<N8nText v-if="tools.length === 0" size="small" color="text-light">
			{{ i18n.baseText('mcpServers.apps.samples.empty') }}
		</N8nText>
		<div v-for="tool in tools" :key="tool.name" :class="$style.tool">
			<div :class="$style.toolHeader">
				<code :class="$style.toolName">{{ tool.name }}</code>
				<N8nText size="small" color="text-light">
					{{
						i18n.baseText(
							tool.entry ? 'mcpServers.apps.samples.entry' : 'mcpServers.apps.samples.call',
						)
					}}
				</N8nText>
				<N8nTooltip
					v-if="canUpdate && tool.kind === 'workflow'"
					:content="i18n.baseText('mcpServers.apps.samples.lastRun.hint')"
				>
					<N8nButton
						variant="ghost"
						size="xsmall"
						icon="history"
						:label="i18n.baseText('mcpServers.apps.samples.lastRun')"
						:loading="loadingTool === tool.name"
						:disabled="saving || loadingTool !== null"
						:class="$style.lastRun"
						:data-test-id="`mcp-app-sample-last-run-${tool.name}`"
						@click="fillFromLastRun(tool)"
					/>
				</N8nTooltip>
			</div>
			<N8nInput
				:ref="(input: unknown) => setInput(tool.name, input)"
				:model-value="texts[tool.name]"
				type="textarea"
				:autosize="{ minRows: 3, maxRows: 16 }"
				:readonly="!canUpdate || saving"
				:spellcheck="false"
				:placeholder="canUpdate ? i18n.baseText('mcpServers.apps.samples.placeholder') : ''"
				:aria-label="
					i18n.baseText('mcpServers.apps.samples.label', { interpolate: { tool: tool.name } })
				"
				:aria-invalid="errors.has(tool.name) ? 'true' : undefined"
				:aria-describedby="errors.has(tool.name) ? `${errorId}-${tool.name}` : undefined"
				:class="$style.code"
				:data-test-id="`mcp-app-sample-${tool.name}`"
				@update:model-value="texts[tool.name] = String($event)"
				@keydown.enter.meta.prevent="save"
				@keydown.enter.ctrl.prevent="save"
			/>
			<N8nText
				v-if="errors.has(tool.name)"
				:id="`${errorId}-${tool.name}`"
				size="small"
				color="danger"
			>
				{{ errors.get(tool.name) }}
			</N8nText>
		</div>
		<div v-if="canUpdate && dirty" :class="$style.footer">
			<N8nButton
				variant="ghost"
				size="small"
				:label="i18n.baseText('mcpServers.apps.samples.discard')"
				:disabled="saving"
				data-test-id="mcp-app-samples-discard"
				@click="reset"
			/>
			<N8nButton
				variant="solid"
				size="small"
				:label="i18n.baseText('generic.save')"
				:disabled="saving"
				:loading="saving"
				data-test-id="mcp-app-samples-save"
				@click="save"
			/>
		</div>
	</McpServerPanel>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';

.tool {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.toolHeader {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: var(--spacing--2xs);
}

.toolName {
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--bold);
	overflow-wrap: anywhere;
}

.code textarea {
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--xs);

	// Safari zooms in on a field with smaller text.
	@include breakpoints.breakpoint('sm-and-down') {
		font-size: var(--font-size--md);
	}
}

.lastRun {
	margin-inline-start: auto;
}

.footer {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}
</style>
