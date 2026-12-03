<script setup lang="ts">
import { N8nCallout, N8nCopyInput, N8nLoading, N8nText } from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { mcpInfoApi } from '@/api';
import AgentConfigSnippets from '@/components/AgentConfigSnippets.vue';
import ConnectedAgents from '@/components/ConnectedAgents.vue';
import PageHeader from '@/components/PageHeader.vue';
import PersonalTokens from '@/components/PersonalTokens.vue';
import SectionCard from '@/components/SectionCard.vue';
import { t } from '@/i18n';
import { absoluteUrl } from '@/utils/format';

const mcpUrl = ref<string | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

onMounted(async () => {
	try {
		mcpUrl.value = absoluteUrl((await mcpInfoApi.get()).mcpUrl);
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	} finally {
		loading.value = false;
	}
});
</script>

<template>
	<div :class="$style.page">
		<PageHeader :title="t('agent.title')" :description="t('agent.description')" />

		<SectionCard :title="t('agent.setup.title')" data-test-id="agent-setup">
			<N8nLoading v-if="loading" :rows="3" />
			<N8nCallout v-else-if="error" theme="danger">
				{{ t('agent.error.mcpInfo', { message: error }) }}
			</N8nCallout>
			<template v-else-if="mcpUrl">
				<N8nCopyInput
					:value="mcpUrl"
					:label="t('agent.setup.url')"
					size="large"
					data-test-id="agent-mcp-url"
				/>
				<N8nText size="small" color="text-light">{{ t('agent.setup.signInHint') }}</N8nText>
				<AgentConfigSnippets :url="mcpUrl" />
			</template>
		</SectionCard>

		<SectionCard
			:title="t('agents.title')"
			:description="t('agents.description')"
			data-test-id="agent-connected"
		>
			<ConnectedAgents />
		</SectionCard>

		<SectionCard
			:title="t('tokens.title')"
			:description="t('tokens.description')"
			data-test-id="agent-tokens"
		>
			<PersonalTokens :mcp-url="mcpUrl" />
		</SectionCard>
	</div>
</template>

<style module>
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.page > header {
	margin-bottom: 0;
}
</style>
