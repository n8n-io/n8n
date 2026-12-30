<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { useMcpHostApp } from '@mcp-apps/composables/use-mcp-host-app';
import { useMcpHostContextStyles } from '@mcp-apps/composables/use-mcp-host-context-styles';
import { useI18n } from '@mcp-apps/i18n';

import {
	initialValues,
	isWorkflowFormSpec,
	SUBMIT_WORKFLOW_FORM_TOOL_NAME,
	toSubmitValues,
	type FormValues,
} from './form';

const { t } = useI18n();
const { app, connectionStatus, hostContext, toolResult } = useMcpHostApp({
	name: 'n8n-workflow-form',
	version: '1.0.0',
});
useMcpHostContextStyles(hostContext);

const spec = computed(() => (isWorkflowFormSpec(toolResult.value) ? toolResult.value : undefined));
const values = ref<FormValues>({});
const status = ref<'editing' | 'sending' | 'sent'>('editing');
const errorText = ref('');
const sentText = ref('');

// A new form (the host can reuse the app) starts clean.
watch(spec, (next) => {
	if (!next) return;
	values.value = initialValues(next);
	status.value = 'editing';
	errorText.value = '';
	sentText.value = '';
});

function resultText(result: { content?: Array<{ type: string; text?: string }> }): string {
	return (result.content ?? [])
		.map((part) => (part.type === 'text' ? (part.text ?? '') : ''))
		.join('\n')
		.trim();
}

async function submit() {
	const form = spec.value;
	if (!app.value || !form || status.value !== 'editing') return;

	// The server checks the values and returns what to fix, so the rules live in one place.
	status.value = 'sending';
	errorText.value = '';
	try {
		const result = await app.value.callServerTool({
			name: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
			arguments: {
				workflowId: form.workflowId,
				values: toSubmitValues(form.fields, values.value),
			},
		});
		if (spec.value !== form) return;
		const text = resultText(result);
		if (result.isError) {
			errorText.value = text || t('workflowForm.failed');
			status.value = 'editing';
			return;
		}
		status.value = 'sent';
		sentText.value = text;
		// Tell the model what happened so the conversation can continue from here.
		await app.value
			.sendMessage({
				role: 'user',
				content: [
					{ type: 'text', text: t('workflowForm.message', { title: form.title, result: text }) },
				],
			})
			.catch(() => undefined);
	} catch (error) {
		if (spec.value !== form) return;
		errorText.value = error instanceof Error ? error.message : String(error);
		status.value = 'editing';
	}
}
</script>

<template>
	<main class="form-app">
		<p v-if="connectionStatus === 'failed'" class="error">
			{{ t('workflowForm.connectionFailed') }}
		</p>
		<p v-else-if="!spec" class="muted">{{ t('workflowForm.loading') }}</p>

		<template v-else>
			<header class="header">
				<h1 class="title">{{ spec.title }}</h1>
				<p v-if="spec.description" class="muted">{{ spec.description }}</p>
			</header>

			<div v-if="status === 'sent'" role="status">
				<p class="title">{{ t('workflowForm.sent') }}</p>
				<p class="muted">{{ sentText || t('workflowForm.sentDetail') }}</p>
			</div>

			<form v-else class="fields" novalidate @submit.prevent="submit">
				<fieldset v-for="field in spec.fields" :key="field.key" class="field">
					<legend v-if="field.type === 'multiselect'" class="label">
						{{ field.label }}<span v-if="field.required" aria-hidden="true"> *</span>
					</legend>
					<label v-else class="label" :for="`field-${field.key}`">
						{{ field.label }}<span v-if="field.required" aria-hidden="true"> *</span>
					</label>
					<div v-if="field.type === 'multiselect'" class="choices">
						<label v-for="option in field.options" :key="option" class="choice">
							<input v-model="values[field.key]" type="checkbox" :value="option" />
							{{ option }}
						</label>
					</div>
					<select
						v-else-if="field.type === 'select'"
						:id="`field-${field.key}`"
						v-model="values[field.key]"
						:required="field.required"
					>
						<option value="" :disabled="field.required">{{ t('workflowForm.choose') }}</option>
						<option v-for="option in field.options" :key="option" :value="option">
							{{ option }}
						</option>
					</select>
					<textarea
						v-else-if="field.type === 'textarea'"
						:id="`field-${field.key}`"
						v-model="values[field.key]"
						:placeholder="field.placeholder"
						:required="field.required"
						rows="3"
					/>
					<input
						v-else
						:id="`field-${field.key}`"
						v-model="values[field.key]"
						:type="field.type"
						:placeholder="field.placeholder"
						:required="field.required"
					/>
				</fieldset>

				<p v-if="errorText" class="error" role="alert">{{ errorText }}</p>

				<button type="submit" class="submit" :disabled="status === 'sending'">
					{{ status === 'sending' ? t('workflowForm.sending') : t('workflowForm.send') }}
				</button>
			</form>
		</template>
	</main>
</template>

<style scoped>
/* Colors and fonts come from the chat app (MCP Apps host style variables). */
.form-app {
	--form-fg: var(--color-text-primary, CanvasText);
	--form-muted: var(--color-text-secondary, GrayText);
	--form-line: var(--color-border-primary, color-mix(in srgb, CanvasText 20%, transparent));
	--form-radius: var(--border-radius-md, 8px);
	box-sizing: border-box;
	width: 100%;
	padding: 16px;
	color: var(--form-fg);
	font-family: var(--font-sans, system-ui, sans-serif);
	font-size: 14px;
}
.header {
	margin-bottom: 16px;
}
.title {
	margin: 0;
	font-size: 16px;
	font-weight: 600;
}
.muted {
	margin: 4px 0 0;
	color: var(--form-muted);
}
.fields {
	display: flex;
	flex-direction: column;
	gap: 14px;
}
.field {
	display: flex;
	flex-direction: column;
	gap: 6px;
	margin: 0;
	padding: 0;
	border: none;
	min-width: 0;
}
.choices {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.choice {
	display: flex;
	align-items: center;
	gap: 8px;
}
.choice input {
	width: auto;
	margin: 0;
}
.label {
	padding: 0;
	font-weight: 500;
}
/* A legend sits outside the fieldset's flex layout, so it doesn't get the gap. */
legend.label {
	margin-bottom: 6px;
}
input,
select,
textarea {
	box-sizing: border-box;
	width: 100%;
	padding: 8px 10px;
	border: 1px solid var(--form-line);
	border-radius: var(--form-radius);
	background: transparent;
	color: inherit;
	font: inherit;
}
input:focus-visible,
select:focus-visible,
textarea:focus-visible {
	outline: 2px solid var(--form-muted);
	outline-offset: 1px;
}
.submit {
	padding: 10px;
	border: none;
	border-radius: var(--form-radius);
	background: var(--form-fg);
	color: var(--color-background-primary, Canvas);
	font: inherit;
	font-weight: 600;
	cursor: pointer;
}
.submit:disabled {
	opacity: 0.6;
	cursor: progress;
}
.error {
	margin: 0;
	color: var(--color-text-danger, #d93025);
}
</style>
