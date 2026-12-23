<script lang="ts" setup>
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { N8nButton, N8nIcon } from '@n8n/design-system';

import { VIEWS } from '@n8n/frontend-constants/views';

const i18n = useI18n();
const router = useRouter();

async function goBack() {
	await router.push({ name: VIEWS.AUTHENTICATION_SETTINGS });
}
</script>

<template>
	<!-- The LDAP page predates N8nSettingsLayout; this mirrors its back action. -->
	<div :class="$style.backRow">
		<N8nButton
			variant="ghost"
			size="small"
			:class="$style.backButton"
			data-test-id="settings-authentication-back"
			@click="goBack"
		>
			<template #icon>
				<N8nIcon icon="arrow-left" />
			</template>
			{{ i18n.baseText('settings.authentication.back') }}
		</N8nButton>
	</div>
</template>

<style lang="scss" module>
/* Pinned to the top-leading corner of the settings area, as N8nSettingsLayout does. */
.backRow {
	position: absolute;
	top: var(--spacing--lg);
	inset-inline-start: var(--spacing--lg);
	display: flex;
}

.backButton {
	/* Pull the ghost button's inner padding so the arrow aligns to the 24px inset. */
	margin-inline-start: calc(-1 * var(--spacing--xs));
}
</style>
