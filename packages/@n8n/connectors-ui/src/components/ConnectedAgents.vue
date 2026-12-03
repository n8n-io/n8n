<script setup lang="ts">
import type { AgentDto } from '@n8n/connectors-manifest';
import { N8nButton, N8nLoading, N8nTableBase, N8nText } from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { agentsApi } from '@/api';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';

const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const agents = ref<AgentDto[]>([]);
const loading = ref(true);

async function load() {
	try {
		agents.value = await agentsApi.list();
	} catch (error) {
		showError(error, t('agents.error.load'));
	} finally {
		loading.value = false;
	}
}

onMounted(load);

async function revoke(agent: AgentDto) {
	const confirmed = await confirm({
		title: t('agents.revoke.title'),
		message: t('agents.revoke.message', { name: agent.name }),
		confirmLabel: t('agents.revoke.confirm'),
	});
	if (!confirmed) return;
	try {
		await agentsApi.revoke(agent.clientId);
		agents.value = agents.value.filter((item) => item.clientId !== agent.clientId);
		showSuccess(t('agents.revoked'));
	} catch (error) {
		showError(error, t('agents.error.revoke'));
	}
}
</script>

<template>
	<div>
		<N8nLoading v-if="loading" :rows="2" />
		<N8nText v-else-if="agents.length === 0" size="small" color="text-light">
			{{ t('agents.empty') }}
		</N8nText>
		<N8nTableBase v-else data-test-id="agents-table">
			<thead>
				<tr>
					<th>{{ t('agents.column.name') }}</th>
					<th>{{ t('agents.column.redirectUris') }}</th>
					<th>{{ t('agents.column.connected') }}</th>
					<th>{{ t('agents.column.lastUsed') }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr v-for="agent in agents" :key="agent.clientId" data-test-id="agent-row">
					<td>
						<N8nText bold>{{ agent.name }}</N8nText>
					</td>
					<td>
						<div :class="$style.uris">
							<code v-for="uri in agent.redirectUris" :key="uri">{{ uri }}</code>
						</div>
					</td>
					<td>{{ formatDateTime(agent.connectedAt) }}</td>
					<td>{{ formatDateTime(agent.lastUsedAt) }}</td>
					<td :class="$style.actions">
						<N8nButton
							variant="ghost"
							size="small"
							data-test-id="agent-revoke"
							@click="revoke(agent)"
						>
							{{ t('agents.revoke.button') }}
						</N8nButton>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>
	</div>
</template>

<style module>
.uris {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	white-space: normal;
	word-break: break-all;
}

.actions {
	text-align: right;
}
</style>
