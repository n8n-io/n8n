<script setup lang="ts">
import type {
	ConnectionDto,
	IntegrationToolDto,
	IntegrationToolsDto,
	ToolKind,
} from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nLink,
	N8nLoading,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { computed, ref, watch } from 'vue';

import { connectionsApi, toolsApi } from '@/api';
import ConnectionDialog from '@/components/ConnectionDialog.vue';
import SectionCard from '@/components/SectionCard.vue';
import { useOAuthReturn } from '@/composables/useOAuthReturn';
import { useToast } from '@/composables/useToast';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';

const props = defineProps<{ slug: string }>();

const { showError } = useToast();

const data = ref<IntegrationToolsDto | null>(null);
const connections = ref<ConnectionDto[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const saving = ref(false);
const dialogOpen = ref(false);

const kindLabel: Record<ToolKind, MessageKey> = {
	action: 'tools.kind.action',
	mcp: 'tools.kind.mcp',
	proxy: 'tools.kind.proxy',
};

const tools = computed(() => data.value?.tools ?? []);
const enabledCount = computed(() => tools.value.filter((tool) => tool.enabled).length);
const activeConnection = computed(() =>
	connections.value.find((connection) => connection.id === data.value?.activeConnectionId),
);

async function load() {
	error.value = null;
	try {
		const [toolList, connectionList] = await Promise.all([
			toolsApi.list(props.slug),
			connectionsApi.list().catch(() => []),
		]);
		data.value = toolList;
		connections.value = connectionList;
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	} finally {
		loading.value = false;
	}
}

useOAuthReturn(load);

watch(
	() => props.slug,
	async () => {
		loading.value = true;
		await load();
	},
	{ immediate: true },
);

/** Applies the changes at once, then takes the state from the server. */
async function apply(changes: Array<{ key: string; enabled: boolean }>) {
	if (!data.value || changes.length === 0) return;
	const previous = data.value;
	const next = new Map(changes.map((change) => [change.key, change.enabled]));
	data.value = {
		...previous,
		tools: previous.tools.map((tool) => ({ ...tool, enabled: next.get(tool.key) ?? tool.enabled })),
	};
	saving.value = true;
	try {
		data.value = await toolsApi.updateSettings({ integrationSlug: props.slug, changes });
	} catch (e) {
		data.value = previous;
		showError(e, t('tools.error.save'));
	} finally {
		saving.value = false;
	}
}

async function toggle(tool: IntegrationToolDto, enabled: boolean) {
	await apply([{ key: tool.key, enabled }]);
}

async function setAll(target: (tool: IntegrationToolDto) => boolean) {
	await apply(
		tools.value
			.filter((tool) => tool.enabled !== target(tool))
			.map((tool) => ({ key: tool.key, enabled: target(tool) })),
	);
}

const enableAll = async () => await setAll(() => true);
const readOnlyOnly = async () => await setAll((tool) => tool.readOnly === true);
const disableAll = async () => await setAll(() => false);
</script>

<template>
	<SectionCard
		:title="t('tools.title')"
		:description="t('tools.description')"
		data-test-id="integration-tools"
	>
		<template #actions>
			<N8nButton
				variant="ghost"
				size="small"
				:disabled="saving || !tools.length"
				data-test-id="tools-enable-all"
				@click="enableAll"
			>
				{{ t('tools.bulk.enableAll') }}
			</N8nButton>
			<N8nButton
				variant="ghost"
				size="small"
				:disabled="saving || !tools.length"
				data-test-id="tools-read-only"
				@click="readOnlyOnly"
			>
				{{ t('tools.bulk.readOnly') }}
			</N8nButton>
			<N8nButton
				variant="ghost"
				size="small"
				:disabled="saving || !tools.length"
				data-test-id="tools-disable-all"
				@click="disableAll"
			>
				{{ t('tools.bulk.disableAll') }}
			</N8nButton>
		</template>

		<N8nLoading v-if="loading" :rows="4" />
		<N8nCallout v-else-if="error" theme="danger">
			{{ t('tools.error.load', { message: error }) }}
		</N8nCallout>
		<template v-else-if="data">
			<div :class="$style.status" data-test-id="tools-connection-status">
				<template v-if="data.connected">
					<N8nBadge variant="success" leading-icon="circle-check">
						{{ t('tools.connected') }}
					</N8nBadge>
					<N8nText v-if="activeConnection" size="small" color="text-light">
						{{ t('tools.activeConnection', { name: activeConnection.name }) }}
					</N8nText>
					<N8nLink :to="{ name: 'connections' }" size="small">
						{{ t('tools.manageConnections') }}
					</N8nLink>
				</template>
				<template v-else-if="data.connectionCount > 0">
					<N8nBadge variant="warning" data-test-id="tools-turned-off">
						{{ t('tools.turnedOff') }}
					</N8nBadge>
					<N8nText size="small" color="text-light">{{ t('tools.turnedOffHint') }}</N8nText>
					<N8nLink :to="{ name: 'connections' }" size="small">
						{{ t('tools.manageConnections') }}
					</N8nLink>
				</template>
				<template v-else>
					<N8nBadge variant="subtle">{{ t('tools.notConnected') }}</N8nBadge>
					<N8nText size="small" color="text-light">{{ t('tools.notConnectedHint') }}</N8nText>
					<N8nButton size="small" data-test-id="tools-connect" @click="dialogOpen = true">
						{{ t('tools.connect') }}
					</N8nButton>
				</template>
			</div>

			<N8nCallout v-if="data.mcpError" theme="warning" data-test-id="tools-mcp-error">
				{{ t('tools.mcpError', { message: data.mcpError }) }}
			</N8nCallout>

			<N8nText v-if="tools.length === 0" size="small" color="text-light">
				{{ t('tools.empty') }}
			</N8nText>
			<template v-else>
				<N8nText size="small" color="text-light" data-test-id="tools-count">
					{{ t('tools.count', { enabled: enabledCount, total: tools.length }) }}
				</N8nText>
				<div :class="$style.list">
					<div
						v-for="tool in tools"
						:key="tool.key"
						:class="[$style.row, !tool.enabled && $style.off]"
						data-test-id="tool-row"
					>
						<div :class="$style.main">
							<div :class="$style.title">
								<N8nText bold>{{ tool.title }}</N8nText>
								<code :class="$style.toolName">{{ tool.toolName }}</code>
							</div>
							<div :class="$style.badges">
								<N8nBadge variant="outline" size="xsmall">{{ t(kindLabel[tool.kind]) }}</N8nBadge>
								<N8nBadge v-if="tool.readOnly === true" variant="subtle" size="xsmall">
									{{ t('tools.readOnly') }}
								</N8nBadge>
							</div>
							<N8nText v-if="tool.detailsKnown" size="small" color="text-base">
								{{ tool.description }}
							</N8nText>
							<N8nText v-else size="small" color="text-light" data-test-id="tool-details-unknown">
								{{ t('tools.detailsUnknown') }}
							</N8nText>
						</div>
						<N8nSwitch
							:model-value="tool.enabled"
							:aria-label="t('tools.switchLabel', { name: tool.toolName })"
							data-test-id="tool-switch"
							@update:model-value="toggle(tool, $event === true)"
						/>
					</div>
				</div>
			</template>
		</template>

		<ConnectionDialog
			v-model:open="dialogOpen"
			:connection="null"
			:preset-integration="slug"
			@saved="load"
		/>
	</SectionCard>
</template>

<style module>
.status {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
}

.list {
	display: flex;
	flex-direction: column;
	border-top: var(--border);
}

.row {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--md);
	padding: var(--spacing--xs);
	border-bottom: var(--border);
}

.off .main {
	opacity: 0.6;
}

.main {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.title {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: var(--spacing--2xs);
}

.toolName {
	color: var(--text-color--subtle);
}

.badges {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}
</style>
