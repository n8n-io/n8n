<script setup lang="ts">
import type { OAuthRequestDto } from '@n8n/connectors-manifest';
import {
	N8nButton,
	N8nCallout,
	N8nHeading,
	N8nIcon,
	N8nInputLabel,
	N8nLoading,
	N8nText,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';

import { ApiError, oauthApi } from '@/api';
import FocusedPage from '@/components/FocusedPage.vue';
import { useAuth } from '@/composables/useAuth';
import { t } from '@/i18n';

const props = defineProps<{ requestId: string }>();

const auth = useAuth();

const request = ref<OAuthRequestDto | null>(null);
const loading = ref(true);
const invalid = ref(false);
const error = ref<string | null>(null);
const deciding = ref<'approve' | 'deny' | null>(null);
const redirecting = ref(false);

const expired = computed(
	() => !!request.value && new Date(request.value.expiresAt).getTime() < Date.now(),
);

watch(
	() => props.requestId,
	async (requestId) => {
		loading.value = true;
		invalid.value = false;
		error.value = null;
		request.value = null;
		if (!requestId) {
			invalid.value = true;
			loading.value = false;
			return;
		}
		try {
			request.value = await oauthApi.getRequest(requestId);
		} catch (e) {
			if (e instanceof ApiError && (e.status === 404 || e.status === 410)) invalid.value = true;
			else error.value = e instanceof Error ? e.message : String(e);
		} finally {
			loading.value = false;
		}
	},
	{ immediate: true },
);

async function decide(decision: 'approve' | 'deny') {
	if (!request.value) return;
	deciding.value = decision;
	error.value = null;
	try {
		const result =
			decision === 'approve'
				? await oauthApi.approve(request.value.id)
				: await oauthApi.deny(request.value.id);
		redirecting.value = true;
		window.location.href = result.redirectUrl;
	} catch (e) {
		if (e instanceof ApiError && (e.status === 404 || e.status === 410)) invalid.value = true;
		else error.value = e instanceof Error ? e.message : String(e);
	} finally {
		deciding.value = null;
	}
}
</script>

<template>
	<FocusedPage>
		<N8nLoading v-if="loading" :rows="4" />

		<template v-else-if="invalid || expired">
			<N8nHeading tag="h1" size="xlarge">{{ t('oauth.invalid.title') }}</N8nHeading>
			<N8nCallout theme="warning" data-test-id="oauth-invalid">
				{{ t('oauth.invalid.message') }}
			</N8nCallout>
		</template>

		<template v-else-if="redirecting">
			<N8nHeading tag="h1" size="xlarge">{{ t('oauth.redirecting.title') }}</N8nHeading>
			<N8nText color="text-light" data-test-id="oauth-redirecting">
				{{ t('oauth.redirecting.message') }}
			</N8nText>
		</template>

		<template v-else-if="request">
			<div :class="$style.titles">
				<N8nHeading tag="h1" size="xlarge" data-test-id="oauth-title">
					{{ t('oauth.title', { name: request.clientName }) }}
				</N8nHeading>
				<N8nText color="text-light">
					{{ t('oauth.description', { name: request.clientName }) }}
				</N8nText>
			</div>

			<ul :class="$style.grants">
				<li>
					<N8nIcon icon="check" size="small" color="success" />
					<N8nText size="small">{{ t('oauth.grant.use') }}</N8nText>
				</li>
				<li>
					<N8nIcon icon="check" size="small" color="success" />
					<N8nText size="small">{{ t('oauth.grant.search') }}</N8nText>
				</li>
				<li>
					<N8nIcon icon="x" size="small" color="text-light" />
					<N8nText size="small">{{ t('oauth.grant.secrets') }}</N8nText>
				</li>
			</ul>

			<div :class="$style.redirect">
				<N8nInputLabel :label="t('oauth.redirectUri')" />
				<code :class="$style.uri" data-test-id="oauth-redirect-uri">{{ request.redirectUri }}</code>
				<N8nText size="small" color="text-light">{{ t('oauth.redirectUriHint') }}</N8nText>
			</div>

			<N8nText v-if="auth.user.value" size="small" color="text-light">
				{{ t('oauth.signedInAs', { email: auth.user.value.email }) }}
			</N8nText>

			<N8nCallout v-if="error" theme="danger" data-test-id="oauth-error">{{ error }}</N8nCallout>

			<div :class="$style.actions">
				<N8nButton
					variant="outline"
					size="large"
					:loading="deciding === 'deny'"
					:disabled="deciding !== null"
					data-test-id="oauth-deny"
					@click="decide('deny')"
				>
					{{ t('oauth.deny') }}
				</N8nButton>
				<N8nButton
					size="large"
					:loading="deciding === 'approve'"
					:disabled="deciding !== null"
					data-test-id="oauth-approve"
					@click="decide('approve')"
				>
					{{ t('oauth.approve') }}
				</N8nButton>
			</div>
		</template>

		<N8nCallout v-else-if="error" theme="danger">{{ error }}</N8nCallout>
	</FocusedPage>
</template>

<style module>
.titles {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.grants {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.grants li {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.redirect {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);
}

.uri {
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--bold);
	word-break: break-all;
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}
</style>
