<script setup lang="ts">
import type { CreatedPersonalTokenDto, PersonalTokenDto } from '@n8n/connectors-manifest';
import {
	N8nButton,
	N8nCallout,
	N8nCopyInput,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nLoading,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { personalTokensApi } from '@/api';
import AgentConfigSnippets from '@/components/AgentConfigSnippets.vue';
import FormField from '@/components/FormField.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';

defineProps<{ mcpUrl: string | null }>();

const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const tokens = ref<PersonalTokenDto[]>([]);
const loading = ref(true);
const created = ref<CreatedPersonalTokenDto | null>(null);
const dialogOpen = ref(false);
const name = ref('');
const creating = ref(false);
const error = ref<string | null>(null);

async function load() {
	try {
		tokens.value = await personalTokensApi.list();
	} catch (e) {
		showError(e, t('tokens.error.load'));
	} finally {
		loading.value = false;
	}
}

onMounted(load);

function openCreate() {
	name.value = '';
	error.value = null;
	dialogOpen.value = true;
}

async function create() {
	if (!name.value.trim()) {
		error.value = t('tokens.error.nameRequired');
		return;
	}
	creating.value = true;
	error.value = null;
	try {
		const token = await personalTokensApi.create({ name: name.value.trim() });
		created.value = token;
		tokens.value = [
			...tokens.value,
			{
				id: token.id,
				name: token.name,
				prefix: token.prefix,
				createdAt: token.createdAt,
				lastUsedAt: token.lastUsedAt,
			},
		];
		dialogOpen.value = false;
	} catch (e) {
		error.value = e instanceof Error ? e.message : String(e);
	} finally {
		creating.value = false;
	}
}

async function revoke(token: PersonalTokenDto) {
	const confirmed = await confirm({
		title: t('tokens.revoke.title'),
		message: t('tokens.revoke.message', { name: token.name }),
		confirmLabel: t('tokens.revoke.confirm'),
	});
	if (!confirmed) return;
	try {
		await personalTokensApi.revoke(token.id);
		tokens.value = tokens.value.filter((item) => item.id !== token.id);
		if (created.value?.id === token.id) created.value = null;
		showSuccess(t('tokens.revoked'));
	} catch (e) {
		showError(e, t('tokens.error.revoke'));
	}
}
</script>

<template>
	<div :class="$style.tokens">
		<div v-if="created" :class="$style.created" data-test-id="token-created">
			<N8nCallout theme="warning">
				<div :class="$style.createdBody">
					<N8nText bold>{{ t('tokens.created.title', { name: created.name }) }}</N8nText>
					<N8nText size="small">{{ t('tokens.created.warning') }}</N8nText>
					<N8nCopyInput
						:value="created.token"
						:label="t('tokens.created.label')"
						size="medium"
						redact
						data-test-id="token-value"
					/>
				</div>
				<template #trailingContent>
					<N8nButton
						variant="ghost"
						size="small"
						data-test-id="token-dismiss"
						@click="created = null"
					>
						{{ t('tokens.created.dismiss') }}
					</N8nButton>
				</template>
			</N8nCallout>
			<AgentConfigSnippets v-if="mcpUrl" :url="mcpUrl" :token="created.token" />
		</div>

		<N8nLoading v-if="loading" :rows="2" />
		<N8nText v-else-if="tokens.length === 0" size="small" color="text-light">
			{{ t('tokens.empty') }}
		</N8nText>
		<N8nTableBase v-else data-test-id="tokens-table">
			<thead>
				<tr>
					<th>{{ t('tokens.column.name') }}</th>
					<th>{{ t('tokens.column.prefix') }}</th>
					<th>{{ t('tokens.column.created') }}</th>
					<th>{{ t('tokens.column.lastUsed') }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr v-for="token in tokens" :key="token.id" data-test-id="token-row">
					<td>{{ token.name }}</td>
					<td>
						<code>{{ `${token.prefix}…` }}</code>
					</td>
					<td>{{ formatDateTime(token.createdAt) }}</td>
					<td>{{ formatDateTime(token.lastUsedAt) }}</td>
					<td :class="$style.actions">
						<N8nButton
							variant="ghost"
							size="small"
							data-test-id="token-revoke"
							@click="revoke(token)"
						>
							{{ t('tokens.revoke.button') }}
						</N8nButton>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>

		<div>
			<N8nButton variant="outline" data-test-id="token-create" @click="openCreate">
				{{ t('tokens.create') }}
			</N8nButton>
		</div>

		<N8nDialog v-model:open="dialogOpen" size="small" :header="t('tokens.dialog.title')">
			<form :class="$style.form" @submit.prevent="create">
				<N8nDialogBody :class="$style.body">
					<FormField
						:label="t('tokens.field.name')"
						input-name="token-name"
						required
						:hint="t('tokens.field.nameHint')"
					>
						<N8nInput id="token-name" v-model="name" autofocus data-test-id="token-name" />
					</FormField>
					<N8nCallout v-if="error" theme="danger">{{ error }}</N8nCallout>
				</N8nDialogBody>
				<N8nDialogFooter>
					<N8nButton variant="ghost" @click="dialogOpen = false">
						{{ t('generic.cancel') }}
					</N8nButton>
					<N8nButton type="submit" :loading="creating" data-test-id="token-create-submit">
						{{ t('tokens.create') }}
					</N8nButton>
				</N8nDialogFooter>
			</form>
		</N8nDialog>
	</div>
</template>

<style module>
.tokens {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.created {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding-bottom: var(--spacing--sm);
	border-bottom: var(--border);
}

.createdBody {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	min-width: 320px;
}

.actions {
	text-align: right;
}

.form {
	display: contents;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
