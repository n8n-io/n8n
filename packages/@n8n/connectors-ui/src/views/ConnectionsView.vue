<script setup lang="ts">
import type { ConnectionDto, IntegrationSummaryDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nIconButton,
	N8nLoading,
	N8nSwitch,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { connectionsApi } from '@/api';
import ConnectionDialog from '@/components/ConnectionDialog.vue';
import EmptyMessage from '@/components/EmptyMessage.vue';
import ImportFromN8nDialog from '@/components/ImportFromN8nDialog.vue';
import IntegrationIcon from '@/components/IntegrationIcon.vue';
import N8nInstancesSection from '@/components/N8nInstancesSection.vue';
import PageHeader from '@/components/PageHeader.vue';
import TestStatus from '@/components/TestStatus.vue';
import { useCatalog } from '@/composables/useCatalog';
import { useConfirm } from '@/composables/useConfirm';
import { useOAuthReturn } from '@/composables/useOAuthReturn';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

const { getCatalog } = useCatalog();
const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const connections = ref<ConnectionDto[]>([]);
const integrations = ref<IntegrationSummaryDto[]>([]);
const loading = ref(true);
const testing = ref<Set<string>>(new Set());
const switching = ref<string | null>(null);
const dialogOpen = ref(false);
const importOpen = ref(false);
const importInstance = ref<string | undefined>();
const instancesSection = ref<InstanceType<typeof N8nInstancesSection> | null>(null);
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
// After a sign-in to n8n, the import dialog opens again with that instance and its credentials.
useOAuthReturn(async (id, kind) => {
	if (kind === 'connection') {
		await load();
		return;
	}
	await instancesSection.value?.refresh(id);
	openImport(id);
});

function openImport(instanceId?: string) {
	importInstance.value = instanceId;
	importOpen.value = true;
}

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

/** Turning a connection on turns off the other connections of its integration on the server. */
async function setActive(connection: ConnectionDto, isActive: boolean) {
	switching.value = connection.id;
	try {
		await connectionsApi.update(connection.id, { isActive });
		connections.value = await connectionsApi.list();
	} catch (error) {
		showError(error, t('connections.error.active'));
	} finally {
		switching.value = null;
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
				<N8nButton variant="outline" data-test-id="connections-import" @click="openImport()">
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
					<th>{{ t('connections.column.active') }}</th>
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
						<N8nSwitch
							:model-value="connection.isActive"
							:disabled="switching !== null"
							:aria-label="t('connections.active.label', { name: connection.name })"
							data-test-id="connection-active"
							@update:model-value="setActive(connection, $event === true)"
						/>
					</td>
					<td>
						<N8nText bold>{{ connection.name }}</N8nText>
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

		<N8nInstancesSection ref="instancesSection" :class="$style.instances" @import="openImport" />

		<ConnectionDialog v-model:open="dialogOpen" :connection="editing" @saved="upsert" />
		<ImportFromN8nDialog
			v-model:open="importOpen"
			:preselect-instance="importInstance"
			@imported="onImported"
			@instances-changed="instancesSection?.refresh()"
		/>
	</div>
</template>

<style module>
.instances {
	margin-top: var(--spacing--xl);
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
