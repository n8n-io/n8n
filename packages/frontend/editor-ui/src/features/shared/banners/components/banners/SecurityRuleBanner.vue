<script lang="ts" setup>
import { N8nButton } from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useRouter } from 'vue-router';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import BaseBanner from './BaseBanner.vue';

const props = defineProps<{
	name: string;
	content: string;
}>();

const i18n = useI18n();
const router = useRouter();
const bannersStore = useBannersStore();

async function viewSettings() {
	// The user acts on the warning, so all rule banners go away, as on close.
	void bannersStore.dismissSecurityRuleBanners();
	await router.push({ name: VIEWS.SECURITY_CENTER });
}
</script>

<template>
	<BaseBanner :name="props.name" theme="warning" dismiss-permanently>
		<template #mainContent>
			<strong data-test-id="security-rule-banner-prefix">{{
				i18n.baseText('settings.securityCenter.banner.prefix')
			}}</strong>
			<!-- Vue drops the line break between the two elements, so the space is explicit. -->
			{{ ' ' }}
			<!-- The backend writes the text, so it renders as plain text. -->
			<span data-test-id="security-rule-banner-text">{{ props.content }}</span>
		</template>
		<template #trailingContent>
			<N8nButton
				variant="outline"
				size="small"
				:label="i18n.baseText('settings.securityCenter.banner.viewSettings')"
				data-test-id="security-rule-banner-view-settings"
				data-attr="security-rule-banner-view-settings"
				@click="viewSettings"
			/>
		</template>
	</BaseBanner>
</template>
