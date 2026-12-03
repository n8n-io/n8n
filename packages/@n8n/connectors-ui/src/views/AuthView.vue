<script setup lang="ts">
import { N8nButton, N8nCallout, N8nHeading, N8nIcon, N8nInput, N8nText } from '@n8n/design-system';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import FormField from '@/components/FormField.vue';
import { useAuth } from '@/composables/useAuth';
import { t } from '@/i18n';
import { safeRedirect } from '@/utils/redirect';

const MIN_PASSWORD_LENGTH = 8;

const auth = useAuth();
const route = useRoute();
const router = useRouter();

const email = ref('');
const password = ref('');
const passwordConfirm = ref('');
const submitting = ref(false);
const error = ref<string | null>(null);
const statusError = ref<string | null>(null);

const isSetup = computed(() => auth.setupRequired.value);
/** The user opened a page that needs a session, such as a connect link. */
const continuesToPage = computed(() => safeRedirect(route.query.redirect) !== '/');

onMounted(async () => {
	try {
		await auth.loadStatus(true);
		if (auth.user.value) await redirect();
	} catch (e) {
		statusError.value = e instanceof Error ? e.message : String(e);
	}
});

async function redirect() {
	await router.replace(safeRedirect(route.query.redirect));
}

function validate(): string | null {
	if (!email.value.trim() || !password.value) return t('auth.error.missing');
	if (!isSetup.value) return null;
	if (password.value.length < MIN_PASSWORD_LENGTH) {
		return t('auth.error.passwordLength', { min: MIN_PASSWORD_LENGTH });
	}
	if (password.value !== passwordConfirm.value) return t('auth.error.passwordMismatch');
	return null;
}

async function submit() {
	error.value = validate();
	if (error.value) return;
	submitting.value = true;
	try {
		const body = { email: email.value.trim(), password: password.value };
		if (isSetup.value) await auth.setup(body);
		else await auth.login(body);
		await redirect();
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	} finally {
		submitting.value = false;
	}
}
</script>

<template>
	<div :class="$style.page">
		<form :class="$style.card" data-test-id="auth-form" @submit.prevent="submit">
			<div :class="$style.brand">
				<N8nIcon icon="plug" size="xlarge" color="primary" />
				<N8nText bold size="large">{{ t('app.name') }}</N8nText>
			</div>
			<div :class="$style.titles">
				<N8nHeading tag="h1" size="xlarge">
					{{ isSetup ? t('auth.setup.title') : t('auth.signIn.title') }}
				</N8nHeading>
				<N8nText color="text-light">
					{{ isSetup ? t('auth.setup.description') : t('auth.signIn.description') }}
				</N8nText>
				<N8nText v-if="continuesToPage" color="text-light" data-test-id="auth-continue">
					{{ t('auth.continue') }}
				</N8nText>
			</div>

			<N8nCallout v-if="statusError" theme="danger">
				{{ t('auth.error.status', { message: statusError }) }}
			</N8nCallout>

			<FormField :label="t('auth.email')" input-name="auth-email" required>
				<N8nInput
					id="auth-email"
					v-model="email"
					type="email"
					autocomplete="email"
					autofocus
					data-test-id="auth-email"
				/>
			</FormField>
			<FormField
				:label="t('auth.password')"
				input-name="auth-password"
				required
				:hint="isSetup ? t('auth.passwordHint', { min: MIN_PASSWORD_LENGTH }) : undefined"
			>
				<N8nInput
					id="auth-password"
					v-model="password"
					type="password"
					:autocomplete="isSetup ? 'new-password' : 'current-password'"
					data-test-id="auth-password"
				/>
			</FormField>
			<FormField
				v-if="isSetup"
				:label="t('auth.passwordConfirm')"
				input-name="auth-password-confirm"
				required
			>
				<N8nInput
					id="auth-password-confirm"
					v-model="passwordConfirm"
					type="password"
					autocomplete="new-password"
					data-test-id="auth-password-confirm"
				/>
			</FormField>

			<N8nCallout v-if="error" theme="danger" data-test-id="auth-error">{{ error }}</N8nCallout>

			<N8nButton
				type="submit"
				variant="solid"
				size="large"
				:loading="submitting"
				data-test-id="auth-submit"
			>
				{{ isSetup ? t('auth.setup.submit') : t('auth.signIn.submit') }}
			</N8nButton>
		</form>
	</div>
</template>

<style module>
.page {
	display: flex;
	align-items: center;
	justify-content: center;
	min-height: 100%;
	padding: var(--spacing--lg);
}

.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	width: 100%;
	max-width: 420px;
	padding: var(--spacing--xl);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--sm);
}

.brand {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.titles {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}
</style>
