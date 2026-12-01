<script setup lang="ts">
import type { AppAuth } from '@n8n/api-types';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

const props = defineProps<{ auth?: AppAuth }>();

const i18n = useI18n();

/** With an external provider, the provider decides who can open the app. */
const externalProvider = computed(() => {
	const auth = props.auth;
	if (auth?.provider !== 'oidc') return undefined;
	return auth.displayName ?? new URL(auth.issuer).host;
});
</script>

<template>
	<div :class="$style.note" data-test-id="app-project-access-note">
		<N8nIcon :icon="externalProvider ? 'globe' : 'info'" size="small" color="text-light" />
		<N8nText size="small" color="text-light">
			{{
				externalProvider
					? i18n.baseText('apps.access.external', { interpolate: { provider: externalProvider } })
					: i18n.baseText('apps.access.project')
			}}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
.note {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
