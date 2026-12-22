import { N8N_CHAT_INTEGRATION_TYPE, type AgentIntegrationDisconnectWarning } from '@n8n/api-types';
import { N8nButton } from '@n8n/design-system';
import { h, readonly, ref } from 'vue';

import { n8nChatDescriptionKey } from '../composables/useAgentsN8nChatVariantC';

import AgentChannelDiscordSetup from '../components/AgentChannelDiscordSetup.vue';
import AgentChannelDiscordEditView from './discord/AgentChannelDiscordEditView.vue';
import AgentChannelFallbackView from './fallback/AgentChannelFallbackView.vue';
import AgentChannelLinearEditView from './linear/AgentChannelLinearEditView.vue';
import AgentChannelLinearSetup from './linear/AgentChannelLinearSetup.vue';
import AgentChannelN8nChatView from './n8nChat/AgentChannelN8nChatView.vue';
import AgentChannelSlackEditView from './slack/AgentChannelSlackEditView.vue';
import AgentChannelSlackRemoveConfirmation from './slack/AgentChannelSlackRemoveConfirmation.vue';
import AgentChannelSlackSetupKindSelector from './slack/AgentChannelSlackSetupKindSelector.vue';
import AgentChannelSlackSetupView from './slack/AgentChannelSlackSetupView.vue';
import { isSlackChannelRuntime, useSlackChannelRuntime } from './slack/useSlackChannelRuntime';
import AgentChannelTeamsEditView from './teams/AgentChannelTeamsEditView.vue';
import AgentChannelTeamsRemoveConfirmation from './teams/AgentChannelTeamsRemoveConfirmation.vue';
import AgentChannelTeamsSetupKindSelector from './teams/AgentChannelTeamsSetupKindSelector.vue';
import AgentChannelTeamsSetupView from './teams/AgentChannelTeamsSetupView.vue';
import { useTeamsChannelRuntime } from './teams/useTeamsChannelRuntime';
import AgentChannelTelegramEditView from './telegram/AgentChannelTelegramEditView.vue';
import AgentChannelTelegramSetup from './telegram/AgentChannelTelegramSetup.vue';
import AgentChannelWebhookRemoveConfirmation from './webhook/AgentChannelWebhookRemoveConfirmation.vue';
import AgentChannelWebhookSetup from './webhook/AgentChannelWebhookSetup.vue';
import type {
	AgentChannelPlatform,
	AgentChannelRuntime,
	AgentChannelRuntimeContext,
} from './types';
import AgentChannelWhatsAppEditView from './whatsapp/AgentChannelWhatsAppEditView.vue';
import AgentChannelWhatsAppRemoveConfirmation from './whatsapp/AgentChannelWhatsAppRemoveConfirmation.vue';
import AgentChannelWhatsAppSetup from './whatsapp/AgentChannelWhatsAppSetup.vue';

function createDefaultRuntime(): AgentChannelRuntime {
	const loading = ref(false);
	return { load: async () => {}, loading: readonly(loading) };
}

const isTeamsResourcesNotDeletedWarning = (
	warning: AgentIntegrationDisconnectWarning,
): warning is AgentIntegrationDisconnectWarning & { action: { url: string } } => {
	return (
		warning.integrationType === 'teams' &&
		warning.code === 'resources_not_deleted' &&
		warning.action?.type === 'open_url' &&
		!!warning.action?.url
	);
};

const isSlackNotDeletedWarning = (
	warning: AgentIntegrationDisconnectWarning,
): warning is AgentIntegrationDisconnectWarning & { action: { url: string } } => {
	return (
		warning.integrationType === 'slack' &&
		warning.code === 'app_not_deleted' &&
		warning.action?.type === 'open_url' &&
		!!warning.action?.url
	);
};

const isWhatsAppNumberStillConnectedWarning = (
	warning: AgentIntegrationDisconnectWarning,
): warning is AgentIntegrationDisconnectWarning & { action: { url: string } } => {
	return (
		warning.integrationType === 'whatsapp' &&
		warning.code === 'number_still_connected' &&
		warning.action?.type === 'open_url' &&
		!!warning.action?.url
	);
};

const fallbackPlatform: AgentChannelPlatform = {
	type: 'unknown',
	setupComponent: AgentChannelFallbackView,
	editComponent: AgentChannelFallbackView,
	getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
};

const platforms = {
	slack: {
		type: 'slack',
		setupComponent: AgentChannelSlackSetupView,
		editComponent: AgentChannelSlackEditView,
		headerContent: {
			setupModal: AgentChannelSlackSetupKindSelector,
		},
		disconnectConfirmationComponent: AgentChannelSlackRemoveConfirmation,
		createRuntime: useSlackChannelRuntime,
		shouldConfirmDisconnect: (runtime, credentialId, { isPublished }) =>
			isPublished && isSlackChannelRuntime(runtime) && runtime.isManagedCredential(credentialId),
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.slack.description'),
			requirement: text('agents.channels.slack.requirement'),
		}),
		presentDisconnectWarning: (warning, { text }) => {
			if (!isSlackNotDeletedWarning(warning)) {
				return null;
			}
			return {
				title: text('agents.channels.modal.slackAppNotDeleted.title'),
				message: h('span', [
					text('agents.channels.modal.slackAppNotDeleted.message'),
					' ',
					h(
						'a',
						{
							href: warning.action.url,
							target: '_blank',
							rel: 'noopener noreferrer',
						},
						text('agents.channels.modal.slackAppNotDeleted.link'),
					),
				]),
			};
		},
	},
	linear: {
		type: 'linear',
		setupComponent: AgentChannelLinearSetup,
		editComponent: AgentChannelLinearEditView,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.linear.description'),
			requirement: text('agents.channels.linear.requirement'),
		}),
		getConnectedDescription: ({ text }) => text('agents.builder.addTrigger.connectedText.linear'),
	},
	telegram: {
		type: 'telegram',
		setupComponent: AgentChannelTelegramSetup,
		editComponent: AgentChannelTelegramEditView,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.telegram.description'),
			requirement: text('agents.channels.telegram.requirement'),
		}),
		getConnectedDescription: ({ text }) => text('agents.builder.addTrigger.connectedText.telegram'),
	},
	discord: {
		type: 'discord',
		setupComponent: AgentChannelDiscordSetup,
		editComponent: AgentChannelDiscordEditView,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.discord.description'),
			requirement: text('agents.channels.discord.requirement'),
		}),
	},
	whatsapp: {
		type: 'whatsapp',
		setupComponent: AgentChannelWhatsAppSetup,
		editComponent: AgentChannelWhatsAppEditView,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.whatsapp.description'),
			requirement: text('agents.channels.whatsapp.requirement'),
		}),
		getConnectedDescription: ({ text }) => text('agents.builder.addTrigger.connectedText.whatsapp'),
		disconnectConfirmationComponent: AgentChannelWhatsAppRemoveConfirmation,
		shouldConfirmDisconnect: () => true,
		// Meta keeps sending the number's messages here after the channel is gone.
		// Not on a restart: the number is gone and the new setup sets the callback URL.
		presentDisconnectWarning: (warning, { text, restart }) => {
			if (restart || !isWhatsAppNumberStillConnectedWarning(warning)) {
				return null;
			}
			const number = warning.details?.displayPhoneNumber;
			return {
				title: number
					? text('agents.channels.whatsapp.removed.title', { number })
					: text('agents.channels.whatsapp.removed.titleNoNumber'),
				message: h(
					'div',
					{
						style: {
							display: 'flex',
							flexDirection: 'column',
							alignItems: 'flex-start',
							gap: 'var(--spacing--2xs)',
						},
					},
					[
						h('span', text('agents.channels.whatsapp.removed.message')),
						h(
							'a',
							{
								href: warning.action.url,
								target: '_blank',
								rel: 'noopener noreferrer',
							},
							[
								text('agents.channels.whatsapp.removed.link'),
								' ',
								h('span', { 'aria-hidden': 'true' }, '↗'),
							],
						),
					],
				),
			};
		},
	},
	teams: {
		type: 'teams',
		setupComponent: AgentChannelTeamsSetupView,
		editComponent: AgentChannelTeamsEditView,
		headerContent: {
			setupModal: AgentChannelTeamsSetupKindSelector,
			setupCard: AgentChannelTeamsSetupKindSelector,
		},
		disconnectConfirmationComponent: AgentChannelTeamsRemoveConfirmation,
		shouldConfirmDisconnect: () => true,
		createRuntime: useTeamsChannelRuntime,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.teams.description'),
			requirement: text('agents.channels.teams.requirement'),
		}),
		presentDisconnectWarning: (warning, { text }) => {
			if (!isTeamsResourcesNotDeletedWarning(warning)) {
				return null;
			}
			return {
				title: text('agents.channels.modal.teamsResourcesNotDeleted.title'),
				message: h(
					'div',
					{
						style: {
							display: 'flex',
							flexDirection: 'column',
							alignItems: 'flex-start',
							gap: 'var(--spacing--xs)',
						},
					},
					[
						h('span', text('agents.channels.modal.teamsResourcesNotDeleted.message')),
						h(
							N8nButton,
							{
								href: warning.action.url,
								target: '_blank',
								variant: 'outline',
								size: 'small',
							},
							() => text('agents.channels.modal.teamsResourcesNotDeleted.link'),
						),
					],
				),
			};
		},
	},
	// One view for setup and edit: whether the channel holds a credential depends on its authentication.
	webhook: {
		type: 'webhook',
		setupComponent: AgentChannelWebhookSetup,
		editComponent: AgentChannelWebhookSetup,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text('agents.channels.webhook.description'),
			requirement: text('agents.channels.webhook.requirement'),
		}),
		disconnectConfirmationComponent: AgentChannelWebhookRemoveConfirmation,
		shouldConfirmDisconnect: () => true,
	},
	[N8N_CHAT_INTEGRATION_TYPE]: {
		type: N8N_CHAT_INTEGRATION_TYPE,
		setupComponent: AgentChannelN8nChatView,
		editComponent: AgentChannelN8nChatView,
		getConnectAction: ({ text }) => ({ label: text('generic.connect') }),
		getListDescription: ({ text }) => ({
			description: text(n8nChatDescriptionKey()),
		}),
	},
} satisfies Record<string, AgentChannelPlatform>;

export function isRegisteredAgentChannelPlatform(type: string): type is keyof typeof platforms {
	return Object.hasOwn(platforms, type);
}

export function getAgentChannelPlatform(type: string): AgentChannelPlatform {
	return isRegisteredAgentChannelPlatform(type) ? platforms[type] : fallbackPlatform;
}

export function createAgentChannelRuntime(
	platform: AgentChannelPlatform,
	context: AgentChannelRuntimeContext,
): AgentChannelRuntime {
	return platform.createRuntime?.(context) ?? createDefaultRuntime();
}

export const agentChannelPlatforms = Object.freeze(platforms);
