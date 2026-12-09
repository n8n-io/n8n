<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
	AgentSlackSettingsSchema,
	type AgentChatAccessEntry,
	type AgentSlackIntegrationSettings,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentApprovalDestinationMenu from '@/features/agents/components/AgentApprovalDestinationMenu.vue';
import AgentPillField from '@/features/agents/components/AgentPillField.vue';
import type { ApprovalDestination } from '@/features/agents/utils/approvalDestination';
import AgentIntegrationCredentialConnection from '../../components/AgentIntegrationCredentialConnection.vue';
import AgentChannelSlackManagedSettings from '../../components/AgentChannelSlackManagedSettings.vue';
import AgentFormSettingRow from '../../components/AgentFormSettingRow.vue';
import type { AgentChannelViewProps } from '../types';
import type { SlackChannelRuntime } from './useSlackChannelRuntime';

const credentialId = defineModel<string>({ default: '' });
const props = defineProps<
	Omit<AgentChannelViewProps, 'runtime'> & { runtime: SlackChannelRuntime }
>();
const emit = defineEmits<{
	create: [];
	edit: [];
}>();

const i18n = useI18n();
const savedSlackSettings = computed(
	() => AgentSlackSettingsSchema.safeParse(props.savedSettings).data,
);
const onlyRespondWhenMentioned = ref(false);
const chatAllowlist = ref<AgentSlackIntegrationSettings['chatAllowlist']>();
const chatAccessLabel = computed(() =>
	i18n.baseText(
		chatAllowlist.value === undefined
			? 'agents.channels.slack.settings.chatAccessAnyone'
			: 'agents.channels.slack.settings.chatAccessRestricted',
	),
);
const matchesSavedCredential = computed(
	() => Boolean(credentialId.value) && credentialId.value === props.savedCredentialId,
);
const accessKindByRecipientKind = { channel: 'conversation', user: 'identity' } as const;
const recipientKindByAccessKind = {
	conversation: 'channel',
	identity: 'user',
} as const satisfies Record<AgentChatAccessEntry['kind'], 'channel' | 'user'>;
const recipientIcons = { channel: 'hash', user: 'user' } as const;
const selectedRecipients = computed(() =>
	(chatAllowlist.value ?? []).map(({ id, kind, name }) => ({
		id,
		kind: recipientKindByAccessKind[kind],
		name,
	})),
);
const accessPills = computed(() =>
	matchesSavedCredential.value
		? selectedRecipients.value.map(({ id, kind, name }) => ({
				value: `${accessKindByRecipientKind[kind]}:${id}`,
				label: kind === 'channel' ? name.replace(/^#/, '') : name,
				icon: recipientIcons[kind],
			}))
		: [],
);

function selectRecipient(destination: ApprovalDestination) {
	if (destination.method !== 'channel' || !matchesSavedCredential.value) return;
	const { id, kind: recipientKind, name } = destination.recipient;
	const kind = accessKindByRecipientKind[recipientKind];
	const allowlist = chatAllowlist.value ?? [];
	if (allowlist.some((entry) => entry.id === id && entry.kind === kind)) return;
	chatAllowlist.value = [...allowlist, { id, kind, name: name || id }];
}

function removeRecipient(value: string) {
	const remaining = chatAllowlist.value?.filter(({ id, kind }) => `${kind}:${id}` !== value);
	chatAllowlist.value = remaining?.length ? remaining : undefined;
}
watch(
	savedSlackSettings,
	(settings) => {
		onlyRespondWhenMentioned.value = settings?.onlyRespondWhenMentioned ?? false;
		chatAllowlist.value = settings?.chatAllowlist;
	},
	{ immediate: true },
);
const currentSettings = computed<AgentSlackIntegrationSettings | undefined>(() => {
	const saved = savedSlackSettings.value;
	const replyChanged =
		onlyRespondWhenMentioned.value !== (saved?.onlyRespondWhenMentioned ?? false);
	const allowlist = chatAllowlist.value && !matchesSavedCredential.value ? [] : chatAllowlist.value;
	if (!replyChanged && allowlist === saved?.chatAllowlist) return saved;

	const { chatAllowlist: _savedAllowlist, ...settings } = saved ?? {};
	return {
		...settings,
		messagingExperience: saved?.messagingExperience ?? 'assistant',
		...(replyChanged ? { onlyRespondWhenMentioned: onlyRespondWhenMentioned.value } : {}),
		...(allowlist ? { chatAllowlist: allowlist } : {}),
	};
});
const settingsRef = ref<InstanceType<typeof AgentChannelSlackManagedSettings>>();
const managed = computed(() => props.runtime.isManagedCredential(credentialId.value));
const validationError = computed(() =>
	managed.value ? (settingsRef.value?.validationError ?? null) : null,
);
const loading = computed(
	() => props.loading || props.runtime.loading.value || props.runtime.settingsLoading.value,
);

async function beforeSave() {
	if (!managed.value) return;
	const settings = settingsRef.value?.currentSettings;
	if (!settings || settingsRef.value?.validationError) return;
	await props.runtime.saveSettings(settings);
}

defineExpose({ currentSettings, validationError, loading, beforeSave });
</script>

<template>
	<div :class="$style.editView" tabindex="-1" data-agent-modal-autofocus>
		<AgentIntegrationCredentialConnection
			v-model="credentialId"
			:integration-type="integration.type"
			:integration-label="integration.label"
			:credentials="credentials"
			:credential-permissions="credentialPermissions"
			:credentials-loading="credentialsLoading"
			:disabled="loading"
			:loading="loading"
			:error-message="errorMessage"
			:error-is-conflict="errorIsConflict"
			@create="emit('create')"
			@edit="emit('edit')"
		/>
		<section :class="$style.section" aria-labelledby="slack-conversations-heading">
			<N8nText id="slack-conversations-heading" tag="h3" size="medium" bold>
				{{ i18n.baseText('agents.channels.slack.settings.label') }}
			</N8nText>
			<N8nSettingsRowGroup :class="$style.settingsGroup" data-testid="slack-conversation-settings">
				<N8nSettingsRow layout="custom">
					<AgentFormSettingRow
						control-id="slack-only-respond-when-mentioned"
						:title="i18n.baseText('agents.channels.slack.settings.onlyRespondWhenMentioned')"
						:description="
							i18n.baseText('agents.channels.slack.settings.onlyRespondWhenMentionedHint')
						"
					>
						<N8nSwitch
							id="slack-only-respond-when-mentioned"
							v-model="onlyRespondWhenMentioned"
							:aria-label="i18n.baseText('agents.channels.slack.settings.onlyRespondWhenMentioned')"
							:disabled="disabled || loading"
							data-testid="slack-only-respond-when-mentioned"
						/>
					</AgentFormSettingRow>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</section>
		<section :class="$style.section" aria-labelledby="slack-permissions-heading">
			<N8nText id="slack-permissions-heading" tag="h3" size="medium" bold>
				{{ i18n.baseText('agents.channels.slack.settings.permissions') }}
			</N8nText>
			<N8nSettingsRowGroup :class="$style.settingsGroup" data-testid="slack-permission-settings">
				<N8nSettingsRow v-if="$slots.additionalSettings" layout="custom">
					<slot name="additionalSettings" />
				</N8nSettingsRow>
				<N8nSettingsRow layout="custom" :class="$style.accessRow">
					<AgentFormSettingRow
						:class="$style.accessSetting"
						control-id="slack-chat-access-picker"
						:title="i18n.baseText('agents.channels.slack.settings.chatAccess')"
						:description="i18n.baseText('agents.channels.slack.settings.chatAccessHint')"
					>
						<AgentApprovalDestinationMenu
							:project-id="projectId"
							:slack-access="{ agentId, credentialId, unrestricted: chatAllowlist === undefined }"
							:excluded-recipients="selectedRecipients"
							:label="i18n.baseText('agents.channels.slack.settings.chatAccess')"
							:disabled="disabled || loading || !agentId || !matchesSavedCredential"
							@select="selectRecipient"
							@allow-anyone="chatAllowlist = undefined"
						>
							<template #trigger>
								<N8nButton
									id="slack-chat-access-picker"
									variant="outline"
									size="small"
									:disabled="disabled || loading || !agentId || !matchesSavedCredential"
									aria-describedby="slack-chat-access-value"
								>
									<span id="slack-chat-access-value">{{ chatAccessLabel }}</span>
									<N8nIcon icon="chevron-down" size="small" aria-hidden="true" />
								</N8nButton>
							</template>
						</AgentApprovalDestinationMenu>
					</AgentFormSettingRow>
					<AgentPillField
						v-if="accessPills.length"
						:class="$style.accessPills"
						embedded
						hide-label
						hide-add
						:label="i18n.baseText('agents.channels.slack.settings.chatAccessRestricted')"
						:add-label="i18n.baseText('agents.channels.slack.settings.chatAccessAdd')"
						:items="[]"
						:pills="accessPills"
						:disabled="disabled || loading"
						test-id="slack-chat-access"
						@remove="removeRecipient"
					/>
					<N8nText v-if="credentialId && !matchesSavedCredential" size="small" color="text-light">
						{{ i18n.baseText('agents.channels.slack.settings.chatAccessSaveCredential') }}
					</N8nText>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</section>
		<AgentChannelSlackManagedSettings
			v-if="managed"
			ref="settingsRef"
			:settings="runtime.settings.value"
			:loading="runtime.settingsLoading.value"
			:error="runtime.settingsError.value"
			:save-error="runtime.settingsSaveError.value"
			:disabled="loading"
		/>
	</div>
</template>

<style module lang="scss">
.editView {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);

	&:focus {
		outline: none;
	}
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.settingsGroup.settingsGroup {
	background: transparent;
	overflow: visible;

	> * > [data-test-id='settings-row-divider'] {
		inset-inline: 0;
	}
}

.accessRow .accessPills.accessPills {
	padding: 0;
}

// Floating UI treats a query container as the fixed popover's containing block.
@media (max-width: 28rem) {
	.accessSetting.accessSetting {
		flex-direction: column;
		align-items: flex-start;
		gap: var(--spacing--4xs);
	}
}
</style>
