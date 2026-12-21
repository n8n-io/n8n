<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nNotice, N8nRadioGroup, N8nRadioGroupItem } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { fetchApiKey, rotateApiKey, type McpKeyPreset } from '../mcp.api';
import ConnectionParameter from './ConnectionParameter.vue';
import McpConfigSnippet from './McpConfigSnippet.vue';

const props = defineProps<{ serverUrl: string }>();
const emit = defineEmits<{
	copied: [type: 'serverUrl' | 'accessToken' | 'mcpJson'];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const rbacStore = useRBACStore();
const canIssue = computed(
	() => rbacStore.hasScope('mcpApiKey:create') && rbacStore.hasScope('mcpApiKey:rotate'),
);
const loading = ref(true);
const hasKey = ref<boolean>();
const preset = ref<McpKeyPreset>('read-only');
const confirming = ref(false);
const issuing = ref(false);
// Keep the secret in this tab only. Do not put it in the shared store.
const secret = ref('');
const connectionString = computed(() =>
	JSON.stringify(
		{
			mcpServers: {
				'n8n-mcp': {
					type: 'http',
					url: props.serverUrl,
					headers: { Authorization: `Bearer ${secret.value}` },
				},
			},
		},
		null,
		2,
	),
);

onMounted(async () => {
	try {
		await fetchApiKey(rootStore.restApiContext);
		hasKey.value = true;
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 404) {
			hasKey.value = false;
		} else {
			toast.showError(error, i18n.baseText('settings.mcp.error.fetching.apiKey'));
		}
	} finally {
		loading.value = false;
	}
});

async function issueKey() {
	if (!confirming.value || !canIssue.value || issuing.value) return;
	issuing.value = true;
	try {
		const { apiKey } = await rotateApiKey(rootStore.restApiContext, preset.value);
		secret.value = apiKey;
		hasKey.value = true;
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.mcp.error.rotating.apiKey'));
	} finally {
		issuing.value = false;
		confirming.value = false;
	}
}
</script>

<template>
	<div :class="$style.container" data-test-id="mcp-access-token-tab">
		<ConnectionParameter
			id="oauth-server-url"
			:label="i18n.baseText('settings.mcp.connectDialog.serverUrl')"
			:value="props.serverUrl"
			@copy="emit('copied', 'serverUrl')"
		/>
		<N8nLoading v-if="loading" :loading="loading" variant="button" />
		<N8nNotice v-else-if="!canIssue" :content="i18n.baseText('settings.mcp.access.token.denied')" />
		<template v-else-if="secret">
			<N8nNotice :content="i18n.baseText('settings.mcp.access.token.notice')" />
			<ConnectionParameter
				id="access-token"
				:value="secret"
				:label="i18n.baseText('settings.mcp.connectDialog.tab.accessToken')"
				:info-tip="i18n.baseText('settings.mcp.instructions.apiKey.tip')"
				@copy="emit('copied', 'accessToken')"
			/>
			<div data-test-id="mcp-access-token-json">
				<label :class="$style.label">
					{{ i18n.baseText('settings.mcp.connectDialog.jsonConfig') }}
				</label>
				<McpConfigSnippet :value="connectionString" @copy="emit('copied', 'mcpJson')" />
			</div>
		</template>
		<template v-else-if="hasKey !== undefined">
			<N8nRadioGroup
				v-model="preset"
				orientation="vertical"
				:aria-label="i18n.baseText('settings.mcp.access.token.preset.label')"
				:disabled="confirming"
			>
				<N8nRadioGroupItem
					v-for="option in ['read-only', 'build', 'full'] as const"
					:key="option"
					:value="option"
					:label="i18n.baseText(`settings.mcp.access.token.preset.${option}.label`)"
					:aria-label="i18n.baseText(`settings.mcp.access.token.preset.${option}.label`)"
					:description="i18n.baseText(`settings.mcp.access.token.preset.${option}.description`)"
				/>
			</N8nRadioGroup>
			<N8nNotice theme="warning">
				{{ i18n.baseText('settings.mcp.access.token.warning') }}
				<span v-if="hasKey">{{ i18n.baseText('settings.mcp.access.token.replace') }}</span>
			</N8nNotice>
			<div v-if="confirming" :class="$style.actions">
				<N8nButton
					variant="outline"
					:disabled="issuing"
					:label="i18n.baseText('generic.cancel')"
					@click="confirming = false"
				/>
				<N8nButton
					:variant="hasKey ? 'destructive' : 'solid'"
					:loading="issuing"
					:label="i18n.baseText('generic.confirm')"
					@click="issueKey"
				/>
			</div>
			<N8nButton
				v-else
				:label="
					hasKey
						? i18n.baseText('settings.mcp.access.token.rotate')
						: i18n.baseText('settings.mcp.access.token.create')
				"
				@click="confirming = true"
			/>
		</template>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}

.label {
	display: inline-flex;
	font-size: var(--font-size--sm);
	color: var(--color--text--shade-1);
	margin-bottom: var(--spacing--4xs);
}
</style>
