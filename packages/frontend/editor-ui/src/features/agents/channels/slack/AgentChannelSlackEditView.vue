<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
	AgentSlackSettingsSchema,
	type AgentChatAccessEntry,
	type AgentSlackIntegrationSettings,
} from '@n8n/api-types';
import { N8nSettingsRow, N8nSettingsRowGroup, N8nSwitch, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentSlackAccessMenu from './AgentSlackAccessMenu.vue';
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
const chatAccessLabel = i18n.baseText('agents.channels.slack.settings.chatAccess');
const matchesSavedCredential = computed(
	() => Boolean(credentialId.value) && credentialId.value === props.savedCredentialId,
);
const accessKindByRecipientKind = { channel: 'conversation', user: 'identity' } as const;
const recipientKindByAccessKind = {
	conversation: 'channel',
	identity: 'user',
} as const satisfies Record<AgentChatAccessEntry['kind'], 'channel' | 'user'>;
const selectedRecipients = computed({
	get: () => {
		if (!matchesSavedCredential.value) return chatAllowlist.value ? [] : undefined;
		return chatAllowlist.value?.map(({ id, kind, name }) => ({
			id,
			kind: recipientKindByAccessKind[kind],
			name,
		}));
	},
	set: (recipients) => {
		if (!matchesSavedCredential.value) return;
		chatAllowlist.value = recipients?.map(({ id, kind, name }) => ({
			id,
			kind: accessKindByRecipientKind[kind],
			name: name || id,
		}));
	},
});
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
const accessDisabled = computed(
	() => props.disabled || loading.value || !props.agentId || !matchesSavedCredential.value,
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
				<N8nSettingsRow
					v-if="$slots.additionalSettings"
					layout="custom"
					:show-divider="false"
					:class="$style.permissionDivider"
				>
					<slot name="additionalSettings" />
				</N8nSettingsRow>
				<N8nSettingsRow layout="custom" :show-divider="false">
					<AgentFormSettingRow
						layout="vertical"
						control-id="slack-chat-access-picker"
						:title="chatAccessLabel"
						:description="i18n.baseText('agents.channels.slack.settings.chatAccessHint')"
					>
						<AgentSlackAccessMenu
							v-model="selectedRecipients"
							:project-id="projectId"
							:agent-id="agentId"
							:credential-id="credentialId"
							:label="chatAccessLabel"
							:disabled="accessDisabled"
						/>
					</AgentFormSettingRow>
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
}

.permissionDivider {
	border-block-end: var(--border-width, 1px) solid var(--border-color--subtle);
}
</style>
