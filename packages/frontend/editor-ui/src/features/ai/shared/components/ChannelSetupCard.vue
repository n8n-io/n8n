<script lang="ts" setup>
/**
 * Shared channel-setup body + orchestration for the `agent_builder_configure_channel`
 * builder tool, rendered by the AI assistant (`InstanceAiChannelSetup.vue`).
 * Kept as its own component — rather than inlined into that consumer —
 * because it owns non-trivial body + composable wiring
 * (`AgentChannel*Setup`) for the tool's suspend payload and emits a single
 * `resolve` event that the consumer translates into its own confirm/resolve
 * transport call.
 */
import { N8nButton, N8nIcon, N8nText, updatedIconSet, type IconName } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { N8N_CHAT_INTEGRATION_TYPE, type ChatIntegrationDescriptor } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { agentsEventBus } from '@/features/agents/agents.eventBus';
import {
	agentChannelPlatforms,
	createAgentChannelRuntime,
	getAgentChannelPlatform,
	isRegisteredAgentChannelPlatform,
} from '@/features/agents/channels/registry';
import { provideAgentPersonalisation } from '@/features/agents/channels/agentPersonalisation';
import { useN8nChatChannel } from '@/features/agents/channels/n8nChat/useN8nChatChannel';
import { n8nChatConnectLabelKey } from '@/features/agents/composables/useAgentsN8nChatVariantC';
import type {
	AgentChannelRestart,
	AgentChannelRuntime,
	AgentChannelViewExpose,
} from '@/features/agents/channels/types';
import {
	getAgent,
	getAgentConfig,
	updateAgentConfig,
} from '@/features/agents/composables/useAgentApi';
import { useAgentChannelRemoval } from '@/features/agents/composables/useAgentChannelRemoval';
import { useAgentChannelSetup } from '@/features/agents/composables/useAgentChannelSetup';
import { useAgentIntegrationStatus } from '@/features/agents/composables/useAgentIntegrationStatus';
import { useAgentIntegrationsCatalog } from '@/features/agents/composables/useAgentIntegrationsCatalog';
import type { AgentResource } from '@/features/agents/types';

const props = defineProps<{
	integrationType: string;
	agentId: string;
	projectId: string;
	/**
	 * External gate an adapter can set once it already considers this card
	 * resolved through its own transport (e.g. instance AI's
	 * `resolvedConfirmationIds`), so a stale/duplicate action can't sneak a
	 * second `resolve` through. Independent of this component's own
	 * double-submit guard.
	 */
	disabled?: boolean;
}>();

const emit = defineEmits<{
	resolve: [{ approved: boolean }];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const { catalog, ensureLoaded, reload: reloadCatalog } = useAgentIntegrationsCatalog();
// n8n Chat is not in the public catalog. It is offered only while its flag is on.
const { withN8nChat } = useN8nChatChannel();
const {
	fetchStatus,
	connectedCredentials,
	integrationSettings,
	integrationApproval,
	loadingMap,
	errorMessages,
	errorIsConflict,
	isConnected: isIntegrationConnected,
	isConfigured: isIntegrationConfigured,
	connect,
	disconnect,
} = useAgentIntegrationStatus(props.projectId, props.agentId);

const submitted = ref(false);
const connectionInFlight = ref(false);
const agent = ref<AgentResource | null>(null);
// This card is not under the builder, so it provides the agent's look itself.
provideAgentPersonalisation(() => agent.value?.config?.personalisation);
const catalogLoading = ref(false);
const catalogLoadFailed = ref(false);
const isN8nChat = computed(() => props.integrationType === N8N_CHAT_INTEGRATION_TYPE);
/** Seeds the n8n Chat view, which reads it once when it mounts. */
const savedDescription = ref('');

const currentIntegration = computed<ChatIntegrationDescriptor>(() => {
	return (
		withN8nChat(catalog.value ?? []).find(
			(integration) => integration.type === props.integrationType,
		) ?? {
			type: props.integrationType,
			label: props.integrationType,
			icon: 'zap',
			credentialTypes: [],
		}
	);
});

const {
	selectedCredentials,
	credentialsLoading,
	credentialPermissions,
	credentialModalOpen,
	getChannelCredentialId,
	getCredentials,
	loadChannelState: loadSharedChannelState,
	createCredential,
	editCredential,
} = useAgentChannelSetup({
	projectId: () => props.projectId,
	currentIntegration,
	connectedCredentials,
	fetchStatus,
});

const projectIdRef = computed(() => props.projectId);
const agentIdRef = computed(() => props.agentId);
const runtimes: Record<string, AgentChannelRuntime> = Object.fromEntries(
	Object.values(agentChannelPlatforms).map((platform) => [
		platform.type,
		createAgentChannelRuntime(platform, {
			projectId: projectIdRef,
			agentId: agentIdRef,
			selectedCredentialId: computed(() => getChannelCredentialId(platform.type)),
			credentialModalOpen,
			fetchStatus,
			isConnected: isIntegrationConnected,
			isConfigured: isIntegrationConfigured,
		}),
	]),
);
const fallbackRuntime = createAgentChannelRuntime(getAgentChannelPlatform('unknown'), {
	projectId: projectIdRef,
	agentId: agentIdRef,
	selectedCredentialId: computed(() => getChannelCredentialId(props.integrationType)),
	credentialModalOpen,
	fetchStatus,
	isConnected: isIntegrationConnected,
	isConfigured: isIntegrationConfigured,
});
const currentPlatform = computed(() => getAgentChannelPlatform(props.integrationType));
const currentRuntime = computed(() => runtimes[props.integrationType] ?? fallbackRuntime);
const channelViewRef = ref<AgentChannelViewExpose>();
const channelActionInFlight = computed(
	() =>
		connectionInFlight.value ||
		currentRuntime.value.loading.value ||
		channelViewRef.value?.loading === true,
);
const integrationLabel = computed(() => currentIntegration.value.label);
const canFinish = computed(() => channelViewRef.value?.canFinish === true);
/** Set once this card saved the channel, which skipping would then remove. */
const savedHere = ref(false);

const connectedDescription = computed(() => {
	if (!isIntegrationConnected(props.integrationType)) return '';
	return (
		currentPlatform.value.getConnectedDescription?.({
			text: (key) => i18n.baseText(key),
		}) ?? ''
	);
});

const currentChannelCredentialId = computed(() => getChannelCredentialId(props.integrationType));
const currentCredentials = computed(() => getCredentials(props.integrationType));
const isConfigured = computed(() => isIntegrationConfigured(props.integrationType));
const isLoading = computed(() => loadingMap.value[props.integrationType] ?? false);
const errorMessage = computed(() => errorMessages.value[props.integrationType] ?? '');

const cardTitle = computed(() =>
	i18n.baseText('agents.channels.modal.connectTitle', {
		interpolate: { channel: integrationLabel.value },
	}),
);

function isIconName(icon: string): icon is IconName {
	return icon in updatedIconSet;
}

function isBlocked() {
	return submitted.value || !!props.disabled;
}

function finish(approved: boolean) {
	if (isBlocked()) return;
	submitted.value = true;
	emit('resolve', { approved });
}

/**
 * The configuration above persists the integration via REST immediately, but the
 * builder's own `configUpdated` refresh only fires for config-mutation tools
 * at end of turn — notify other surfaces (e.g. the agent artifact panel's
 * Channels section) now so they don't stay stale until the run finishes.
 */
function notifyAgentUpdated() {
	agentsEventBus.emit('agentUpdated', { agentId: props.agentId, source: 'channel-setup-card' });
}

async function skipSetup() {
	if (isBlocked() || channelActionInFlight.value) return;

	connectionInFlight.value = true;
	try {
		await disconnect(props.integrationType, '');
		notifyAgentUpdated();
		finish(false);
	} catch {
		// Keep setup pending so the user can retry instead of leaving a draft channel behind.
	} finally {
		connectionInFlight.value = false;
	}
}

const viewSession = ref(0);

const { requestDisconnect } = useAgentChannelRemoval({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	isPublished: () => Boolean(agent.value?.activeVersionId),
	disabled: () => isBlocked() || channelActionInFlight.value,
	status: { disconnect, fetchStatus, loadingMap },
	runtimeFor: () => currentRuntime.value,
	onRemoved: (_, { restartWith }) => {
		notifyAgentUpdated();
		if (!restartWith) return;
		currentRuntime.value.reset?.(restartWith);
		selectedCredentials.value[props.integrationType] = restartWith.credentialId;
		savedHere.value = false;
		viewSession.value += 1;
	},
});

function restartSetup(restart: AgentChannelRestart) {
	void requestDisconnect(
		props.integrationType,
		connectedCredentials.value[props.integrationType] || currentChannelCredentialId.value,
		restart,
	);
}

/**
 * Saves without resolving: the recommended Teams flow binds its credential
 * mid-flow and still has steps after it.
 */
async function writeChannelConfig(): Promise<boolean> {
	if (isBlocked() || channelActionInFlight.value) return false;
	const credentialId = currentChannelCredentialId.value;
	const credentialRequired = channelViewRef.value?.credentialRequired !== false;
	if ((credentialRequired && !credentialId) || channelViewRef.value?.validationError) return false;

	connectionInFlight.value = true;
	try {
		await channelViewRef.value?.beforeSave?.();
		// Connect replaces the whole entry, so an approval already on it must ride along.
		const approval = integrationApproval.value[props.integrationType];
		await connect(props.integrationType, credentialId, channelViewRef.value?.currentSettings, {
			...(approval ? { approval } : {}),
		});
		notifyAgentUpdated();
		savedHere.value = true;
		return true;
	} catch {
		// useAgentIntegrationStatus exposes the configuration error to the setup component.
		return false;
	} finally {
		connectionInFlight.value = false;
	}
}

async function saveChannelConfig() {
	// A view with steps past the connect resolves the card itself, through `done`.
	if ((await writeChannelConfig()) && !channelViewRef.value?.keepOpenAfterConnect) finish(true);
}

/** Done is also the save for a setup that reopened past the step that binds the credential. */
async function finishSetup() {
	if (!canFinish.value) return finish(true);
	if (await writeChannelConfig()) finish(true);
}

/** Same order as the channel modal: the description lands before n8n Chat connects. */
async function saveN8nChat() {
	if (isBlocked() || channelActionInFlight.value) return;
	const description = channelViewRef.value?.description;
	if (description === undefined) return;

	connectionInFlight.value = true;
	try {
		const { config, configHash } = await getAgentConfig(
			rootStore.restApiContext,
			props.projectId,
			props.agentId,
		);
		if ((config.description ?? '') !== description) {
			await updateAgentConfig(
				rootStore.restApiContext,
				props.projectId,
				props.agentId,
				{ ...config, description },
				configHash,
			);
		}
		await connect(N8N_CHAT_INTEGRATION_TYPE, '');
	} catch (error) {
		// The n8n Chat view shows no inline error.
		toast.showError(error, i18n.baseText('agents.channels.modal.saveChannelError'));
		return;
	} finally {
		connectionInFlight.value = false;
	}
	notifyAgentUpdated();
	finish(true);
}

function handlePlatformConnected() {
	if (isBlocked()) return;
	notifyAgentUpdated();
	finish(true);
}

async function loadSavedDescription() {
	const { config } = await getAgentConfig(rootStore.restApiContext, props.projectId, props.agentId);
	savedDescription.value = config.description ?? '';
}

async function loadChannelState(forceReload = false) {
	catalogLoading.value = true;
	catalogLoadFailed.value = false;
	try {
		let integrations = withN8nChat(
			await (forceReload ? reloadCatalog(props.projectId) : ensureLoaded(props.projectId)),
		);
		const requiresDescriptor =
			props.integrationType !== 'slack' && isRegisteredAgentChannelPlatform(props.integrationType);

		if (
			requiresDescriptor &&
			!forceReload &&
			!integrations.some((integration) => integration.type === props.integrationType)
		) {
			integrations = withN8nChat(await reloadCatalog(props.projectId));
		}

		if (
			requiresDescriptor &&
			!integrations.some((integration) => integration.type === props.integrationType)
		) {
			catalogLoadFailed.value = true;
			return;
		}

		await Promise.all([
			loadSharedChannelState(integrations),
			currentRuntime.value.load(),
			isN8nChat.value ? loadSavedDescription() : undefined,
		]);

		try {
			agent.value = await getAgent(rootStore.restApiContext, props.projectId, props.agentId);
		} catch {
			agent.value = null;
		}
	} catch {
		catalogLoadFailed.value = true;
	} finally {
		catalogLoading.value = false;
	}
}

watch(
	() => [props.projectId, props.agentId, props.integrationType] as const,
	() => {
		void loadChannelState();
	},
	{ immediate: true },
);
</script>

<template>
	<div :class="$style.card">
		<header :class="$style.header">
			<N8nIcon
				v-if="isIconName(currentIntegration.icon)"
				:icon="currentIntegration.icon"
				size="medium"
			/>
			<N8nText :class="$style.title" size="medium" color="text-dark" bold>
				{{ cardTitle }}
			</N8nText>
			<component
				:is="currentPlatform.headerContent?.setupCard"
				v-if="currentPlatform.headerContent?.setupCard && !catalogLoading"
				:runtime="currentRuntime"
				:disabled="channelActionInFlight"
			/>
		</header>

		<div :class="$style.bodyWrapper">
			<N8nLoading
				v-if="catalogLoading"
				:loading="true"
				:rows="3"
				data-testid="channel-setup-catalog-loading"
			/>

			<div
				v-else-if="catalogLoadFailed"
				:class="$style.catalogError"
				data-testid="channel-setup-catalog-error"
			>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('agents.channels.modal.setupLoadError') }}
				</N8nText>
				<N8nButton
					variant="ghost"
					size="small"
					data-testid="channel-setup-catalog-retry"
					@click="loadChannelState(true)"
				>
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</div>

			<component
				v-else
				:is="currentPlatform.setupComponent"
				:key="viewSession"
				ref="channelViewRef"
				v-model="selectedCredentials[integrationType]"
				mode="setup"
				:integration="currentIntegration"
				:credentials="currentCredentials"
				:credential-permissions="credentialPermissions"
				:credentials-loading="credentialsLoading"
				:loading="isLoading || connectionInFlight"
				:disabled="isBlocked()"
				:connected="isConfigured"
				:connected-description="connectedDescription"
				:error-message="errorMessage"
				:error-is-conflict="errorIsConflict[integrationType]"
				:saved-credential-id="connectedCredentials[integrationType] ?? ''"
				:saved-settings="integrationSettings[integrationType]"
				:is-published="Boolean(agent?.activeVersionId)"
				:agent-name="agent?.name ?? agentId"
				:project-id="projectId"
				:agent-id="agentId"
				:force-new-credential="true"
				:simple-setup="true"
				:runtime="currentRuntime"
				:saved-description="isN8nChat ? savedDescription : undefined"
				@create="createCredential"
				@edit="editCredential"
				@connect="saveChannelConfig"
				@connected="handlePlatformConnected"
				@persist="writeChannelConfig"
				@done="finishSetup"
				@restart="restartSetup"
			/>
		</div>

		<!-- Skipping removes the channel, which would orphan the one this card saved. -->
		<footer v-if="!savedHere" :class="$style.footer">
			<N8nButton
				variant="ghost"
				size="medium"
				:disabled="channelActionInFlight"
				data-testid="channel-setup-card-skip"
				@click="skipSetup"
			>
				{{ i18n.baseText('instanceAi.workflowSetup.later') }}
			</N8nButton>
			<!-- The n8n Chat view has no save action of its own. -->
			<N8nButton
				v-if="isN8nChat && !catalogLoading && !catalogLoadFailed"
				variant="solid"
				size="medium"
				:loading="connectionInFlight"
				:disabled="channelActionInFlight || isBlocked()"
				data-testid="channel-setup-card-n8n-chat-save"
				@click="saveN8nChat"
			>
				{{ i18n.baseText(n8nChatConnectLabelKey()) }}
			</N8nButton>
		</footer>
	</div>
</template>

<style lang="scss" module>
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding-top: var(--spacing--sm);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--sm), var(--shadow--outline);
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: 0 var(--spacing--sm);
}

.title {
	text-transform: capitalize;
	flex: 1;
}

.bodyWrapper {
	padding: 0 var(--spacing--sm);
}

.catalogError {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.footer {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
	padding: 0 var(--spacing--sm) var(--spacing--sm);
}
</style>
