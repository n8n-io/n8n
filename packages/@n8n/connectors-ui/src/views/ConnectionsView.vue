<script setup lang="ts">
import type { ConnectionDto, IntegrationSummaryDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nIconButton,
	N8nLoading,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { connectionsApi } from '@/api';
import ConnectionDialog from '@/components/ConnectionDialog.vue';
import EmptyMessage from '@/components/EmptyMessage.vue';
import ImportFromN8nDialog from '@/components/ImportFromN8nDialog.vue';
import IntegrationIcon from '@/components/IntegrationIcon.vue';
import PageHeader from '@/components/PageHeader.vue';
import TestStatus from '@/components/TestStatus.vue';
import { useCatalog } from '@/composables/useCatalog';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

const { getCatalog } = useCatalog();
const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const connections = ref<ConnectionDto[]>([]);
const integrations = ref<IntegrationSummaryDto[]>([]);
const loading = ref(true);
const testing = ref<Set<string>>(new Set());
const makingDefault = ref<string | null>(null);
const dialogOpen = ref(false);
const importOpen = ref(false);
const editing = ref<ConnectionDto | null>(null);

async function load() {
	try {
		const [list, catalog] = await Promise.all([
			connectionsApi.list(),
			getCatalog().catch(() => null),
		]);
		connections.value = list;
		integrations.value = catalog?.integrations ?? [];
	} catch (error) {
		showError(error, t('connections.error.load'));
	} finally {
		loading.value = false;
	}
}

onMounted(load);

function integrationOf(slug: string) {
	return integrations.value.find((integration) => integration.slug === slug);
}

function upsert(connection: ConnectionDto) {
	const exists = connections.value.some((item) => item.id === connection.id);
	connections.value = exists
		? connections.value.map((item) => (item.id === connection.id ? connection : item))
		: [...connections.value, connection];
}

function openCreate() {
	editing.value = null;
	dialogOpen.value = true;
}

function openEdit(connection: ConnectionDto) {
	editing.value = connection;
	dialogOpen.value = true;
}

async function test(connection: ConnectionDto) {
	testing.value = new Set([...testing.value, connection.id]);
	try {
		const result = await connectionsApi.test(connection.id);
		if (result.ok) showSuccess(t('connections.test.ok', { name: connection.name }));
		else showError(result.message ?? '', t('connections.test.failed', { name: connection.name }));
		connections.value = await connectionsApi.list();
	} catch (error) {
		showError(error, t('connections.test.failed', { name: connection.name }));
	} finally {
		const next = new Set(testing.value);
		next.delete(connection.id);
		testing.value = next;
	}
}

async function makeDefault(connection: ConnectionDto) {
	makingDefault.value = connection.id;
	try {
		await connectionsApi.update(connection.id, { isDefault: true });
		connections.value = await connectionsApi.list();
		showSuccess(t('connections.default.done', { name: connection.name }));
	} catch (error) {
		showError(error, t('connections.error.default'));
	} finally {
		makingDefault.value = null;
	}
}

async function remove(connection: ConnectionDto) {
	const confirmed = await confirm({
		title: t('connections.delete.title'),
		message: t('connections.delete.message', { name: connection.name }),
		confirmLabel: t('connections.delete.confirm'),
	});
	if (!confirmed) return;
	try {
		await connectionsApi.remove(connection.id);
		// The server picks a new default connection when the default is deleted.
		connections.value = await connectionsApi.list();
		showSuccess(t('connections.deleted'));
	} catch (error) {
		showError(error, t('connections.error.delete'));
	}
}

async function onImported() {
	try {
		connections.value = await connectionsApi.list();
	} catch (error) {
		showError(error, t('connections.error.load'));
	}
}
</script>

<template>
	<div>
		<PageHeader :title="t('connections.title')" :description="t('connections.description')">
			<template #actions>
				<N8nButton variant="outline" data-test-id="connections-import" @click="importOpen = true">
					{{ t('connections.import') }}
				</N8nButton>
				<N8nButton data-test-id="connections-add" @click="openCreate">
					{{ t('connections.add') }}
				</N8nButton>
			</template>
		</PageHeader>

		<N8nLoading v-if="loading" :rows="4" />
		<EmptyMessage v-else-if="connections.length === 0" :message="t('connections.empty')">
			<N8nButton variant="outline" @click="openCreate">{{ t('connections.add') }}</N8nButton>
		</EmptyMessage>
		<N8nTableBase v-else data-test-id="connections-table">
			<thead>
				<tr>
					<th>{{ t('connections.column.name') }}</th>
					<th>{{ t('connections.column.integration') }}</th>
					<th>{{ t('connections.column.source') }}</th>
					<th>{{ t('connections.column.lastTest') }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr v-for="connection in connections" :key="connection.id" data-test-id="connection-row">
					<td>
						<div :class="$style.name">
							<N8nText bold>{{ connection.name }}</N8nText>
							<N8nBadge
								v-if="connection.isDefault"
								variant="info"
								size="xsmall"
								leading-icon="star"
								data-test-id="connection-default"
							>
								{{ t('connections.default.badge') }}
							</N8nBadge>
						</div>
					</td>
					<td>
						<div :class="$style.integration">
							<IntegrationIcon
								:icon-url="integrationOf(connection.integrationSlug)?.iconUrl ?? null"
								:title="connection.integrationSlug"
							/>
							<div :class="$style.stack">
								<N8nText>
									{{
										integrationOf(connection.integrationSlug)?.title ?? connection.integrationSlug
									}}
								</N8nText>
								<N8nText size="small" color="text-light">
									<code>{{ connection.authMethodId }}</code>
								</N8nText>
							</div>
						</div>
					</td>
					<td>
						<div :class="$style.stack">
							<N8nBadge
								:variant="connection.source === 'n8n' ? 'info' : 'subtle'"
								:leading-icon="connection.source === 'n8n' ? 'server' : undefined"
							>
								{{
									connection.source === 'n8n'
										? t('connections.source.n8n')
										: t('connections.source.manual')
								}}
							</N8nBadge>
							<N8nText v-if="connection.sourceRef" size="small" color="text-light">
								{{
									t('connections.source.ref', {
										instance: connection.sourceRef.instanceName,
										credential: connection.sourceRef.credentialName,
									})
								}}
							</N8nText>
						</div>
					</td>
					<td>
						<TestStatus
							:status="connection.lastTestStatus"
							:error="connection.lastTestError"
							:tested-at="connection.lastTestedAt"
						/>
					</td>
					<td>
						<div :class="$style.rowActions">
							<N8nButton
								v-if="!connection.isDefault"
								variant="ghost"
								size="small"
								:loading="makingDefault === connection.id"
								:disabled="makingDefault !== null"
								data-test-id="connection-make-default"
								@click="makeDefault(connection)"
							>
								{{ t('connections.default.make') }}
							</N8nButton>
							<N8nButton
								variant="outline"
								size="small"
								:loading="testing.has(connection.id)"
								data-test-id="connection-test"
								@click="test(connection)"
							>
								{{ t('generic.test') }}
							</N8nButton>
							<N8nIconButton
								icon="pencil"
								variant="ghost"
								:aria-label="t('generic.edit')"
								:title="t('generic.edit')"
								data-test-id="connection-edit"
								@click="openEdit(connection)"
							/>
							<N8nIconButton
								icon="trash-2"
								variant="ghost"
								:aria-label="t('generic.delete')"
								:title="t('generic.delete')"
								data-test-id="connection-delete"
								@click="remove(connection)"
							/>
						</div>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>

		<ConnectionDialog v-model:open="dialogOpen" :connection="editing" @saved="upsert" />
		<ImportFromN8nDialog v-model:open="importOpen" @imported="onImported" />
	</div>
</template>

<style module>
.name {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.integration {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.stack {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
}

.rowActions {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--spacing--4xs);
}
</style>
