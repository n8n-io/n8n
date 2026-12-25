<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { N8nPreviewBadge, N8nSettingsLayout, N8nSettingsPageHeader } from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';

import { useExecutionLimitsAccess } from '../composables/useExecutionLimitsAccess';
import { EXECUTION_LIMITS_DOCS_URL } from '../execution-limits.constants';
import InstancePolicySection from '../instance/InstancePolicySection.vue';
import ProjectPoliciesSection from '../policies/ProjectPoliciesSection.vue';

const i18n = useI18n();
const { canReadProjectPolicies } = useExecutionLimitsAccess();
const router = useRouter();
const settingsStore = useSettingsStore();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });

function onBack() {
	void router.push({ name: VIEWS.SECURITY_SETTINGS });
}

onMounted(() => {
	documentTitle.set(i18n.baseText('executionLimits.page.title'));
});
</script>

<template>
	<N8nSettingsLayout
		show-back
		:back-label="i18n.baseText('settings.security')"
		:class="$style.layout"
		@back="onBack"
	>
		<N8nSettingsPageHeader
			:title="i18n.baseText('executionLimits.page.title')"
			:description="i18n.baseText('executionLimits.page.description')"
			:docs-url="EXECUTION_LIMITS_DOCS_URL"
		>
			<template #titleTrailing>
				<N8nPreviewBadge data-test-id="execution-limits-preview-badge" />
			</template>
		</N8nSettingsPageHeader>
		<InstancePolicySection />
		<ProjectPoliciesSection v-if="canReadProjectPolicies" />
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.layout {
	padding-top: 0;
}
</style>
