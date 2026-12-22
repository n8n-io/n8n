<script setup lang="ts">
/**
 * DESIGN PREVIEW ONLY. Notification preferences of one person, opened from the gear of the Inbox.
 * The choices stay in this browser. Nothing sends email or Slack messages.
 */
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nSegmentControl,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ref, watch } from 'vue';

import { loadPreferences, savePreferences, type NotificationPreferences } from './inboxFindings';

const open = defineModel<boolean>('open', { required: true });
const i18n = useI18n();
const preferences = ref<NotificationPreferences>(loadPreferences());

watch(preferences, savePreferences, { deep: true });

const followedOptions = [
	{ value: 'every', label: i18n.baseText('inbox.findings.preferences.followed.every') },
	{ value: 'digest', label: i18n.baseText('inbox.findings.preferences.followed.digest') },
	{ value: 'weekly', label: i18n.baseText('inbox.findings.preferences.followed.weekly') },
];

function onFollowedChange(value: string | boolean) {
	if (value === 'every' || value === 'digest' || value === 'weekly')
		preferences.value.followed = value;
}
</script>

<template>
	<N8nDialog
		v-model:open="open"
		size="medium"
		:header="i18n.baseText('inbox.findings.preferences.title')"
		:aria-description="i18n.baseText('inbox.findings.preferences.intro')"
		data-test-id="inbox-preferences"
	>
		<N8nDialogBody>
			<N8nText tag="p" size="small" color="text-light" :class="$style.intro">{{
				i18n.baseText('inbox.findings.preferences.intro')
			}}</N8nText>
			<N8nSettingsRowGroup>
				<N8nSettingsRow
					:title="i18n.baseText('inbox.findings.preferences.email')"
					:description="i18n.baseText('inbox.findings.preferences.email.description')"
				>
					<template #action>
						<N8nSwitch
							v-model="preferences.email"
							:aria-label="i18n.baseText('inbox.findings.preferences.email')"
							data-test-id="inbox-preferences-email"
						/>
					</template>
				</N8nSettingsRow>
				<N8nSettingsRow
					:title="i18n.baseText('inbox.findings.preferences.slack')"
					:description="i18n.baseText('inbox.findings.preferences.slack.description')"
				>
					<template #action>
						<N8nButton
							v-if="!preferences.slackConnected"
							variant="outline"
							size="small"
							:label="i18n.baseText('inbox.findings.preferences.slack.connect')"
							data-test-id="inbox-preferences-slack-connect"
							@click="preferences.slackConnected = true"
						/>
						<N8nButton
							v-else
							variant="ghost"
							size="small"
							:label="i18n.baseText('inbox.findings.preferences.slack.disconnect')"
							@click="preferences.slackConnected = false"
						/>
					</template>
				</N8nSettingsRow>
				<N8nSettingsRow
					:title="i18n.baseText('inbox.findings.preferences.followed')"
					:description="i18n.baseText('inbox.findings.preferences.followed.description')"
				>
					<template #action>
						<N8nSegmentControl
							:model-value="preferences.followed"
							:options="followedOptions"
							size="small"
							data-test-id="inbox-preferences-followed"
							@update:model-value="onFollowedChange"
						/>
					</template>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style module lang="scss">
.intro {
	margin: 0 0 var(--spacing--sm);
}
</style>
