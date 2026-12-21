<script setup lang="ts">
import {
	mcpServerAppSchema,
	type McpServerApp,
	type McpServerDetailResponse,
} from '@n8n/api-types';
import {
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import {
	computed,
	defineAsyncComponent,
	nextTick,
	ref,
	shallowRef,
	useId,
	useTemplateRef,
	watch,
} from 'vue';

import { appToolRoles, serverToolRoles } from '../utils/app-tool-roles';
import { brokenReasonText } from '../utils/tool-broken-reason';
import McpServerToolChip from './McpServerToolChip.vue';

const McpServerAppPreview = defineAsyncComponent(
	async () => await import('./McpServerAppPreview.vue'),
);

const props = defineProps<{
	initialApp: McpServerApp;
	server: McpServerDetailResponse;
	canUpdate: boolean;
	saving: boolean;
}>();

const emit = defineEmits<{
	close: [];
	inspect: [toolId: string];
	save: [app: McpServerApp | null, draftVersionId: string];
}>();

const i18n = useI18n();
const app = shallowRef(props.initialApp);
const draftVersionId = ref(props.server.draftVersionId);
const conflict = computed(() => draftVersionId.value !== props.server.draftVersionId);
const name = ref(app.value.name);
const html = ref(app.value.html);
const dirty = computed(() => name.value.trim() !== app.value.name || html.value !== app.value.html);
const canSave = computed(() => props.canUpdate && !props.saving && !conflict.value && dirty.value);
const nameInput = useTemplateRef<InstanceType<typeof N8nInput>>('nameInput');
const htmlInput = useTemplateRef<InstanceType<typeof N8nInput>>('htmlInput');
const nameErrorId = useId();
const htmlErrorId = useId();
const submitted = ref(false);
const nameError = computed(() => fieldError('name', name.value));
const htmlError = computed(() => fieldError('html', html.value));
const confirmRemove = ref(false);
const tab = ref('tools');
// Keep the original source and draft together until the user can copy their edits.
watch(
	() => props.server.draftVersionId,
	(version) => {
		confirmRemove.value = false;
		if (dirty.value) return;
		const next = props.server.apps?.find(({ id }) => id === app.value.id);
		if (!next) return emit('close');
		app.value = next;
		name.value = next.name;
		html.value = next.html;
		draftVersionId.value = version;
	},
);

const tabs = computed(() => [
	{ value: 'tools', label: i18n.baseText('mcpServers.tools.section.tools'), disabled: dirty.value },
	{ value: 'preview', label: i18n.baseText('mcpServers.apps.previewTab'), disabled: dirty.value },
	{ value: 'source', label: i18n.baseText('mcpServers.apps.source') },
]);

const otherAppRoles = computed(() =>
	serverToolRoles(
		props.server.apps?.filter(({ id }) => id !== app.value.id).map(appToolRoles) ?? [],
	),
);

const newModelTools = computed(() =>
	props.server.tools
		.filter(({ id }) => app.value.appOnlyToolIds.includes(id) && !otherAppRoles.value.has(id))
		.map(({ toolName }) => toolName),
);

const sections = computed(() => {
	const linked = appToolRoles(app.value);
	const tools = props.server.tools
		.filter(({ kind }) => kind !== 'skill')
		.map((tool) => {
			const other = otherAppRoles.value.get(tool.id);
			const local = linked.get(tool.id);
			const role =
				other === 'shared' && local !== 'entry' ? other : (local ?? other ?? 'modelOnly');
			return {
				tool,
				access: i18n.baseText(`mcpServers.apps.role.${role}`),
				warning: brokenReasonText(tool),
			};
		});
	return [
		{
			title: i18n.baseText('mcpServers.apps.linked'),
			rows: tools.filter(({ tool }) => linked.has(tool.id)),
		},
		{
			title: i18n.baseText('mcpServers.apps.other'),
			rows: tools.filter(({ tool }) => !linked.has(tool.id)),
		},
	].filter(({ rows }) => rows.length);
});

function fieldError(field: 'name' | 'html', value: string) {
	if (!submitted.value) return;
	const result = mcpServerAppSchema.shape[field].safeParse(value);
	if (result.success) return;
	const issue = result.error.issues[0];
	if (issue.code === 'too_big') {
		return i18n.baseText('mcpServers.apps.tooLong', {
			interpolate: { max: issue.maximum.toLocaleString(i18n.locale) },
		});
	}
	return i18n.baseText(
		field === 'name' ? 'mcpServers.apps.nameRequired' : 'mcpServers.apps.htmlRequired',
	);
}

async function save() {
	if (!canSave.value) return;
	submitted.value = true;
	if (nameError.value || htmlError.value) {
		await nextTick();
		const input = nameError.value ? nameInput : htmlInput;
		input.value?.focus();
		return;
	}
	emit('save', { ...app.value, name: name.value.trim(), html: html.value }, draftVersionId.value);
}

function inspect(toolId: string) {
	emit('close');
	emit('inspect', toolId);
}
</script>

<template>
	<N8nDialog
		open
		:header="app.name"
		:aria-description="i18n.baseText('mcpServers.apps.description')"
		size="2xlarge"
		@update:open="!$event && !saving && emit('close')"
	>
		<N8nDialogBody :class="$style.body">
			<N8nTabs v-model="tab" :options="tabs" show-border />
			<template v-if="tab === 'tools'">
				<N8nText size="small">{{ i18n.baseText('mcpServers.apps.visibility') }}</N8nText>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.apps.inspect') }}
				</N8nText>
				<section v-for="section in sections" :key="section.title">
					<N8nText tag="h3" size="small" bold>{{ section.title }}</N8nText>
					<ul :class="$style.tools">
						<li
							v-for="{ tool, access, warning } in section.rows"
							:key="tool.id"
							:class="$style.tool"
						>
							<div :class="$style.row">
								<McpServerToolChip
									:tool="tool"
									:server-published="server.publishState.status === 'published'"
									@click="inspect(tool.id)"
								/>
								<N8nBadge size="small" variant="outline">{{ access }}</N8nBadge>
							</div>
							<N8nText size="small">
								{{ tool.description || i18n.baseText('mcpServers.tools.row.noDescription') }}
							</N8nText>
							<N8nText v-if="warning" size="small" color="warning">{{ warning }}</N8nText>
						</li>
					</ul>
				</section>
			</template>
			<McpServerAppPreview
				v-else-if="tab === 'preview'"
				:key="draftVersionId"
				:app="app"
				:server="server"
				:can-update="canUpdate"
			/>
			<template v-else>
				<N8nText v-if="conflict" role="alert" color="warning">
					{{ i18n.baseText('mcpServers.apps.draftChanged') }}
				</N8nText>
				<N8nInputLabel :label="i18n.baseText('generic.name')" input-name="mcp-app-name">
					<N8nInput
						id="mcp-app-name"
						ref="nameInput"
						v-model="name"
						:readonly="!canUpdate || saving || conflict"
						:aria-invalid="nameError ? 'true' : undefined"
						:aria-describedby="nameError ? nameErrorId : undefined"
					/>
					<N8nText v-if="nameError" :id="nameErrorId" role="alert" size="small" color="danger">
						{{ nameError }}
					</N8nText>
				</N8nInputLabel>
				<N8nInputLabel :label="i18n.baseText('mcpServers.apps.html')" input-name="mcp-app-html">
					<N8nInput
						id="mcp-app-html"
						ref="htmlInput"
						v-model="html"
						:aria-invalid="htmlError ? 'true' : undefined"
						:aria-describedby="htmlError ? htmlErrorId : undefined"
						type="textarea"
						:rows="14"
						:readonly="!canUpdate || saving || conflict"
						:spellcheck="false"
						:class="$style.code"
					/>
					<N8nText v-if="htmlError" :id="htmlErrorId" role="alert" size="small" color="danger">
						{{ htmlError }}
					</N8nText>
				</N8nInputLabel>
				<N8nInputLabel
					v-if="Object.keys(app.samples).length"
					:label="i18n.baseText('mcpServers.apps.samples')"
					input-name="mcp-app-samples"
				>
					<N8nInput
						id="mcp-app-samples"
						:model-value="JSON.stringify(app.samples, null, 2)"
						type="textarea"
						:rows="4"
						readonly
						:class="$style.code"
					/>
				</N8nInputLabel>
			</template>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nText size="small" color="text-light" :class="$style.network">
				{{ i18n.baseText('mcpServers.apps.network') }}
			</N8nText>
			<N8nButton
				v-if="canUpdate && !dirty"
				variant="ghost"
				icon="trash-2"
				:disabled="saving"
				:label="i18n.baseText('mcpServers.apps.remove')"
				@click="confirmRemove = true"
			/>
			<N8nButton
				variant="outline"
				:disabled="saving"
				:label="i18n.baseText(dirty ? 'generic.cancel' : 'generic.close')"
				@click="emit('close')"
			/>
			<N8nButton
				v-if="canUpdate && tab === 'source'"
				variant="solid"
				:label="i18n.baseText('generic.save')"
				:disabled="!canSave"
				:loading="saving"
				@click="save"
			/>
		</N8nDialogFooter>
		<N8nAlertDialog
			:open="confirmRemove"
			stacked
			:title="i18n.baseText('mcpServers.apps.removeTitle', { interpolate: { name: app.name } })"
			:description="i18n.baseText('mcpServers.apps.removeDescription')"
			:action-label="i18n.baseText('mcpServers.apps.remove')"
			:cancel-label="i18n.baseText('generic.cancel')"
			action-variant="destructive"
			:loading="saving"
			@update:open="!saving && (confirmRemove = $event)"
			@action="emit('save', null, draftVersionId)"
		>
			<N8nText v-if="newModelTools.length" size="small" color="warning">
				{{
					i18n.baseText('mcpServers.apps.newModelTools', {
						interpolate: { tools: newModelTools.join(', ') },
					})
				}}
			</N8nText>
		</N8nAlertDialog>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.tools {
	list-style: none;
	margin: 0;
	padding: 0;
}

.tool {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-block: var(--spacing--xs);
	overflow-wrap: anywhere;

	& + & {
		border-top: var(--border);
	}
}

.row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

.code {
	font-family: var(--font-family--monospace);
}

.network {
	margin-inline-end: auto;
}
</style>
