<script setup lang="ts">
import {
	MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_VERSION_NAME_MAX_LENGTH,
	mcpServerChangesetSchema,
	type McpServerChangeset,
	type McpServerPublishBlocker,
	type McpServerResponse,
	type PublishMcpServerDto,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nIcon,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nLoading2,
	N8nText,
} from '@n8n/design-system';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import { getMcpServer, getMcpServerChangeset, publishMcpServer } from '../mcp-servers.api';
import { reviewAppChanges } from '../utils/app-tool-roles';
import { suggestVersionDescription, suggestVersionName } from '../utils/publish-summary';

// The look of the version form in the workflow publish dialog. A module cannot import the
// editor, so this file repeats it.
const props = defineProps<{
	projectId: string;
	serverId: string;
}>();

const emit = defineEmits<{
	published: [server: McpServerResponse];
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const latestFetch = useLatestFetch();

const changeset = ref<McpServerChangeset | null>(null);
const loading = ref(false);
const publishing = ref(false);
/** The draft moved after the dialog loaded it. The fields show the new changes. */
const draftMoved = ref(false);
const versionName = ref('');
const description = ref('');
const nameInput = useTemplateRef<{ focus: () => void; select: () => void }>('nameInput');

const blockers = computed(() => changeset.value?.blockers ?? []);
const trimmedName = computed(() => versionName.value.trim());
const canSubmit = computed(
	() =>
		changeset.value !== null &&
		blockers.value.length === 0 &&
		trimmedName.value !== '' &&
		!publishing.value,
);

const appChanges = ref<ReturnType<typeof reviewAppChanges>>([]);

function describeAccess({
	name,
	before,
	after,
}: ReturnType<typeof reviewAppChanges>[number]['tools'][number]) {
	const from = i18n.baseText(`mcpServers.apps.role.${before}`);
	const to = i18n.baseText(`mcpServers.apps.role.${after}`);
	return i18n.baseText('mcpServers.apps.toolAccess', {
		interpolate: { name, access: from === to ? to : `${from} → ${to}` },
	});
}

/** Fills in both fields from the changes, with no AI call. */
function fillIn() {
	if (!changeset.value) return;
	versionName.value = suggestVersionName(changeset.value);
	description.value = suggestVersionDescription(changeset.value);
}

async function showChangeset(next: McpServerChangeset, isLatest: () => boolean) {
	// Only the detail response includes unchanged apps. Never mix two draft versions.
	const draft = next.appChanges?.length
		? await getMcpServer(rootStore.restApiContext, props.projectId, props.serverId).catch(
				() => undefined,
			)
		: undefined;
	if (!isLatest()) return;
	appChanges.value = reviewAppChanges(
		next,
		draft?.draftVersionId === next.draftVersionId ? draft : undefined,
	);
	changeset.value = next;
	fillIn();
}

async function load() {
	const isLatest = latestFetch.next();
	loading.value = true;
	changeset.value = null;
	appChanges.value = [];
	try {
		const next = await getMcpServerChangeset(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
		if (!isLatest()) return;
		await showChangeset(next, isLatest);
		if (!isLatest()) return;
		loading.value = false;
		// The input is in the DOM only after the load, so the focus at open cannot reach it.
		await nextTick();
		if (isLatest()) nameInput.value?.focus();
	} catch (error) {
		if (!isLatest()) return;
		toast.showError(error, i18n.baseText('mcpServers.publish.dialog.loadError'));
	} finally {
		if (isLatest()) loading.value = false;
	}
}

watch(
	open,
	(isOpen) => {
		if (!isOpen) {
			latestFetch.invalidate();
			return;
		}
		draftMoved.value = false;
		publishing.value = false;
		versionName.value = '';
		description.value = '';
		void load();
	},
	{ immediate: true },
);

function blockerHref(blocker: McpServerPublishBlocker) {
	if (blocker.kind === 'workflow') {
		return router.resolve({ name: VIEWS.WORKFLOW, params: { workflowId: blocker.targetId } }).href;
	}
	if (!router.hasRoute(AGENT_BUILDER_VIEW)) return null;
	return router.resolve({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: props.projectId, agentId: blocker.targetId },
	}).href;
}

function blockerText(blocker: McpServerPublishBlocker) {
	return i18n.baseText(`mcpServers.publish.dialog.blockers.${blocker.reason}`, {
		interpolate: {
			tool: blocker.toolName,
			target:
				blocker.targetName ??
				i18n.baseText(`mcpServers.publish.dialog.blockers.unnamed.${blocker.kind}`),
		},
	});
}

/** The new changeset of a 409, or `null` when the error has none. */
function changesetOfConflict(error: ResponseError) {
	const parsed = mcpServerChangesetSchema.safeParse(error.meta?.changeset);
	return parsed.success ? parsed.data : null;
}

/** The blockers of a 422, or `null` when the error has none. */
function blockersOfRefusal(error: ResponseError) {
	const parsed = mcpServerChangesetSchema.shape.blockers.safeParse(error.meta?.blockers);
	return parsed.success ? parsed.data : null;
}

async function onSubmit() {
	const shown = changeset.value;
	if (!canSubmit.value || !shown) return;
	publishing.value = true;
	const body: PublishMcpServerDto = {
		draftVersionId: shown.draftVersionId,
		versionName: trimmedName.value,
	};
	const trimmedDescription = description.value.trim();
	if (trimmedDescription !== '') body.description = trimmedDescription;
	try {
		const server = await publishMcpServer(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			body,
		);
		emit('published', server);
		open.value = false;
	} catch (error) {
		if (!open.value) return;
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			const next = changesetOfConflict(error);
			draftMoved.value = true;
			if (next) {
				await showChangeset(next, latestFetch.next());
			} else {
				await load();
			}
			return;
		}
		if (error instanceof ResponseError && error.httpStatusCode === 422) {
			const refused = blockersOfRefusal(error);
			if (refused && refused.length > 0) {
				changeset.value = { ...shown, blockers: refused };
				return;
			}
		}
		toast.showError(error, i18n.baseText('mcpServers.publish.error'));
	} finally {
		publishing.value = false;
	}
}

function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	nameInput.value?.focus();
}
</script>

<template>
	<N8nDialog
		:open="open"
		:header="i18n.baseText('mcpServers.publish.dialog.title')"
		:aria-description="i18n.baseText('mcpServers.publish.dialog.ariaDescription')"
		size="medium"
		data-test-id="mcp-server-publish-dialog"
		@update:open="(value: boolean) => !publishing && (open = value)"
		@open-auto-focus="onOpenAutoFocus"
	>
		<N8nDialogBody :class="$style.body">
			<N8nLoading2 v-if="loading" :rows="3" />
			<template v-else>
				<N8nCallout
					v-if="draftMoved"
					theme="warning"
					role="status"
					data-test-id="mcp-server-publish-draft-moved"
				>
					{{ i18n.baseText('mcpServers.publish.dialog.draftMoved') }}
				</N8nCallout>

				<N8nCallout
					v-if="blockers.length > 0"
					theme="danger"
					data-test-id="mcp-server-publish-blockers"
				>
					<N8nText tag="p" size="small" bold>
						{{ i18n.baseText('mcpServers.publish.dialog.blockers.title') }}
					</N8nText>
					<ul :class="$style.blockers">
						<li
							v-for="blocker in blockers"
							:key="blocker.toolKey"
							:class="$style.blocker"
							data-test-id="mcp-server-publish-blocker"
						>
							<N8nText size="small">{{ blockerText(blocker) }}</N8nText>
							<N8nLink
								v-if="blockerHref(blocker)"
								:to="blockerHref(blocker)!"
								new-window
								size="small"
								:data-attr="`mcp-server-publish-blocker-open-${blocker.kind}`"
							>
								{{ i18n.baseText(`mcpServers.publish.dialog.blockers.open.${blocker.kind}`) }}
								<N8nIcon icon="external-link" size="xsmall" />
							</N8nLink>
						</li>
					</ul>
				</N8nCallout>

				<div v-if="appChanges.length" :class="$style.appChanges">
					<N8nText bold>{{ i18n.baseText('mcpServers.apps.title') }}</N8nText>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('mcpServers.apps.visibility') }}
					</N8nText>
					<div v-for="app in appChanges" :key="app.id">
						<N8nText size="small" bold>
							{{
								i18n.baseText(`mcpServers.publish.description.${app.change}`, {
									interpolate: { items: app.name },
								})
							}}
						</N8nText>
						<N8nText v-if="app.sourceChanged" tag="p" size="small">
							{{ i18n.baseText('mcpServers.apps.sourceChanged') }}
						</N8nText>
						<N8nText v-if="app.samplesChanged" tag="p" size="small">
							{{ i18n.baseText('mcpServers.apps.samplesChanged') }}
						</N8nText>
						<N8nText v-for="tool in app.tools" :key="tool.name" tag="p" size="small">
							{{ describeAccess(tool) }}
						</N8nText>
					</div>
				</div>

				<div :class="$style.field">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.publish.dialog.versionName')"
						input-name="mcp-server-publish-version-name"
						required
					>
						<N8nInput
							id="mcp-server-publish-version-name"
							ref="nameInput"
							v-model="versionName"
							:maxlength="MCP_SERVER_VERSION_NAME_MAX_LENGTH"
							:disabled="publishing || !changeset"
							size="large"
							data-test-id="mcp-server-publish-version-name"
							@keydown.enter.prevent="onSubmit"
						/>
					</N8nInputLabel>
					<N8nText size="xsmall" color="text-light" :class="$style.count">
						{{
							i18n.baseText('generic.characterCount', {
								interpolate: {
									count: String(versionName.length),
									max: String(MCP_SERVER_VERSION_NAME_MAX_LENGTH),
								},
							})
						}}
					</N8nText>
				</div>

				<div :class="$style.field">
					<N8nInputLabel
						:label="i18n.baseText('mcpServers.publish.dialog.description')"
						input-name="mcp-server-publish-description"
					>
						<N8nInput
							id="mcp-server-publish-description"
							v-model="description"
							type="textarea"
							:rows="4"
							:maxlength="MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH"
							:disabled="publishing || !changeset"
							size="large"
							data-test-id="mcp-server-publish-description"
						/>
					</N8nInputLabel>
					<N8nText size="xsmall" color="text-light" :class="$style.count">
						{{
							i18n.baseText('generic.characterCount', {
								interpolate: {
									count: String(description.length),
									max: String(MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH),
								},
							})
						}}
					</N8nText>
				</div>
			</template>
		</N8nDialogBody>
		<N8nDialogFooter :class="$style.footer">
			<N8nButton
				variant="ghost"
				icon="refresh-cw"
				:label="i18n.baseText('mcpServers.publish.dialog.fillIn')"
				:disabled="publishing || !changeset"
				:class="$style.fillIn"
				data-test-id="mcp-server-publish-fill-in"
				data-attr="mcp-server-publish-fill-in"
				@click="fillIn"
			/>
			<N8nButton
				variant="ghost"
				:label="i18n.baseText('generic.cancel')"
				:disabled="publishing"
				@click="open = false"
			/>
			<N8nButton
				variant="solid"
				:label="i18n.baseText('mcpServers.publish.dialog.submit')"
				:disabled="!canSubmit"
				:loading="publishing"
				data-test-id="mcp-server-publish-submit"
				data-attr="mcp-server-publish-submit"
				@click="onSubmit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	// With a footer, the dialog sets the body's bottom padding to the focus width. This token adds space.
	--n8n-dialog-body--padding-block-end: var(--spacing--md);
}

.appChanges {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	overflow-wrap: anywhere;
}

.field {
	display: flex;
	flex-direction: column;
}

.count {
	display: flex;
	justify-content: flex-end;
	margin-top: var(--spacing--2xs);
}

.blockers {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	margin: var(--spacing--2xs) 0 0;
	padding: 0;
	list-style: none;
}

.blocker {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.fillIn {
	margin-inline-end: auto;
}
</style>
