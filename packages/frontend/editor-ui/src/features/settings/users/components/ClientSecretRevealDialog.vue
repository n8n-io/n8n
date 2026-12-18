<script lang="ts" setup>
import { computed } from 'vue';
import type { ServiceAccountCredentialCreatedResponse } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nCopyInput,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';

const props = defineProps<{
	/** The new credential with its secret. The dialog shows while it is set. */
	generated: ServiceAccountCredentialCreatedResponse | null;
	accountName: string;
}>();

const emit = defineEmits<{
	close: [];
}>();

const i18n = useI18n();
const rootStore = useRootStore();

const tokenEndpoint = computed(() => `${rootStore.urlBaseEditor.replace(/\/$/, '')}/oauth/token`);
</script>

<template>
	<N8nDialog
		:open="props.generated !== null"
		size="medium"
		:close-on-overlay-click="false"
		:close-on-escape="false"
		:show-close-button="false"
		data-test-id="client-secret-reveal-dialog"
	>
		<!-- Only the Done button closes the dialog, so that the secret does not get lost. -->
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{ i18n.baseText('settings.serviceAccounts.revealDialog.title') }}
			</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody
			v-if="props.generated"
			:class="$style.body"
			data-test-id="service-account-secret"
		>
			<N8nText color="text-base">
				{{
					i18n.baseText('settings.serviceAccounts.revealDialog.summary', {
						interpolate: { name: props.generated.credential.name, account: props.accountName },
					})
				}}
			</N8nText>
			<N8nCallout theme="warning">
				<N8nText step="xs" bold tag="div">
					{{ i18n.baseText('settings.serviceAccounts.createDialog.secret.title') }}
				</N8nText>
				<N8nText step="xs" tag="div">
					{{ i18n.baseText('settings.serviceAccounts.createDialog.secret.hint') }}
				</N8nText>
			</N8nCallout>
			<N8nInputLabel :label="i18n.baseText('settings.serviceAccounts.createDialog.clientId')">
				<N8nCopyInput
					:value="props.generated.clientId"
					:label="i18n.baseText('settings.serviceAccounts.createDialog.clientId')"
					:copy-label="i18n.baseText('settings.serviceAccounts.createDialog.copy')"
					:copied-label="i18n.baseText('settings.serviceAccounts.createDialog.copied')"
				/>
			</N8nInputLabel>
			<N8nInputLabel :label="i18n.baseText('settings.serviceAccounts.createDialog.clientSecret')">
				<!-- redact keeps the secret out of session recordings. -->
				<N8nCopyInput
					:value="props.generated.clientSecret"
					redact
					:label="i18n.baseText('settings.serviceAccounts.createDialog.clientSecret')"
					:copy-label="i18n.baseText('settings.serviceAccounts.createDialog.copy')"
					:copied-label="i18n.baseText('settings.serviceAccounts.createDialog.copied')"
				/>
			</N8nInputLabel>
			<N8nInputLabel :label="i18n.baseText('settings.serviceAccounts.createDialog.tokenEndpoint')">
				<N8nCopyInput
					:value="tokenEndpoint"
					:label="i18n.baseText('settings.serviceAccounts.createDialog.tokenEndpoint')"
					:copy-label="i18n.baseText('settings.serviceAccounts.createDialog.copy')"
					:copied-label="i18n.baseText('settings.serviceAccounts.createDialog.copied')"
				/>
			</N8nInputLabel>
			<dl :class="$style.details">
				<dt>
					<N8nText step="xs" color="text-base">{{
						i18n.baseText('settings.serviceAccounts.createDialog.grantType')
					}}</N8nText>
				</dt>
				<dd>
					<N8nText step="xs" color="text-dark" :class="$style.mono">client_credentials</N8nText>
				</dd>
			</dl>
			<N8nText step="xs" color="text-light">
				{{ i18n.baseText('settings.serviceAccounts.createDialog.resourceHint') }}
			</N8nText>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				:label="i18n.baseText('settings.serviceAccounts.createDialog.done')"
				data-test-id="client-secret-reveal-done"
				@click="emit('close')"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.details {
	display: flex;
	gap: var(--spacing--xs);
	margin: 0;

	dd {
		margin: 0;
	}
}

.mono {
	font-family: var(--font-family--monospace);
}
</style>
