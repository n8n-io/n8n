<script setup lang="ts">
import type { N8nInstanceDto } from '@n8n/connectors-manifest';
import { N8nButton, N8nCallout, N8nInput, N8nLink, N8nText } from '@n8n/design-system';
import { ref } from 'vue';

import { instancesApi } from '@/api';
import FormField from '@/components/FormField.vue';
import { t } from '@/i18n';

const props = defineProps<{
	/** Where n8n sends the browser back after the user allows access. */
	returnPath: string;
	/** Shows a cancel button, for example when other instances exist. */
	cancelable?: boolean;
}>();
const emit = defineEmits<{
	/** Only for an API key. A sign-in leaves the page and comes back through `returnPath`. */
	created: [instance: N8nInstanceDto];
	cancel: [];
}>();

type Mode = 'signIn' | 'apiKey';

const mode = ref<Mode>('signIn');
const name = ref('');
const url = ref('');
const apiKey = ref('');
const saving = ref(false);
const error = ref<string | null>(null);

function hostOf(value: string): string {
	try {
		return new URL(value).host;
	} catch {
		return value;
	}
}

async function submit() {
	if (!url.value.trim() || (mode.value === 'apiKey' && !apiKey.value.trim())) {
		error.value = t('generic.error.required');
		return;
	}
	saving.value = true;
	error.value = null;
	try {
		if (mode.value === 'signIn') {
			const { authorizationUrl } = await instancesApi.startOAuth({
				url: url.value.trim(),
				name: name.value.trim() || undefined,
				returnPath: props.returnPath,
			});
			window.location.assign(authorizationUrl);
			// The page leaves. Keep the button busy until it does.
			return;
		}
		const created = await instancesApi.create({
			name: name.value.trim() || hostOf(url.value.trim()),
			url: url.value.trim(),
			apiKey: apiKey.value.trim(),
		});
		emit('created', created);
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	}
	saving.value = false;
}

function switchMode(next: Mode) {
	mode.value = next;
	error.value = null;
}
</script>

<template>
	<!-- Not a <form>: the connect page places this inside its own form. Enter submits here only. -->
	<div :class="$style.form" data-test-id="instance-connect-form" @keydown.enter.prevent="submit">
		<N8nText size="small" color="text-light">
			{{
				mode === 'signIn'
					? t('instances.dialog.signInDescription')
					: t('instances.dialog.apiKeyDescription')
			}}
		</N8nText>
		<FormField
			:label="t('instances.field.url')"
			input-name="instance-url"
			required
			:hint="t('instances.field.urlHint')"
		>
			<N8nInput
				id="instance-url"
				v-model="url"
				type="url"
				placeholder="https://n8n.example.com"
				data-test-id="instance-url"
			/>
		</FormField>
		<FormField
			:label="t('instances.field.name')"
			input-name="instance-name"
			:hint="t('instances.field.nameHint')"
		>
			<N8nInput
				id="instance-name"
				v-model="name"
				:placeholder="t('instances.field.namePlaceholder')"
				data-test-id="instance-name"
			/>
		</FormField>
		<template v-if="mode === 'apiKey'">
			<FormField :label="t('instances.field.apiKey')" input-name="instance-api-key" required>
				<N8nInput
					id="instance-api-key"
					v-model="apiKey"
					type="password"
					autocomplete="new-password"
					data-test-id="instance-api-key"
				/>
			</FormField>
			<N8nCallout theme="info">{{ t('instances.field.apiKeyScopes') }}</N8nCallout>
		</template>
		<N8nCallout v-if="error" theme="danger" data-test-id="instance-error">{{ error }}</N8nCallout>
		<div :class="$style.footer">
			<N8nLink
				v-if="mode === 'signIn'"
				size="small"
				data-test-id="instance-use-api-key"
				@click="switchMode('apiKey')"
			>
				{{ t('instances.dialog.useApiKey') }}
			</N8nLink>
			<N8nLink
				v-else
				size="small"
				data-test-id="instance-use-sign-in"
				@click="switchMode('signIn')"
			>
				{{ t('instances.dialog.useSignIn') }}
			</N8nLink>
			<div :class="$style.buttons">
				<N8nButton v-if="cancelable" variant="ghost" @click="emit('cancel')">
					{{ t('generic.cancel') }}
				</N8nButton>
				<N8nButton :loading="saving" data-test-id="instance-save" @click="submit">
					{{ mode === 'signIn' ? t('instances.dialog.signIn') : t('generic.save') }}
				</N8nButton>
			</div>
		</div>
	</div>
</template>

<style module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.footer {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.buttons {
	display: flex;
	gap: var(--spacing--2xs);
}
</style>
