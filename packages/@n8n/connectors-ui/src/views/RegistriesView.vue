<script setup lang="ts">
import type { RegistryEndpointDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nIconButton,
	N8nLoading,
	N8nSwitch,
	N8nTableBase,
	N8nText,
} from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { registriesApi } from '@/api';
import PageHeader from '@/components/PageHeader.vue';
import RegistryDialog from '@/components/RegistryDialog.vue';
import { useAuth } from '@/composables/useAuth';
import { useCatalog } from '@/composables/useCatalog';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';

const { isOwner } = useAuth();
const { invalidate } = useCatalog();
const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const registries = ref<RegistryEndpointDto[]>([]);
const loading = ref(true);
const refreshing = ref(false);
const dialogOpen = ref(false);
const editing = ref<RegistryEndpointDto | null>(null);

async function load() {
	try {
		registries.value = await registriesApi.list();
	} catch (error) {
		showError(error, t('registries.error.load'));
	} finally {
		loading.value = false;
	}
}

onMounted(load);

function sorted(list: RegistryEndpointDto[]) {
	return [...list].sort((a, b) => a.priority - b.priority);
}

function replace(updated: RegistryEndpointDto) {
	const exists = registries.value.some((item) => item.id === updated.id);
	registries.value = exists
		? registries.value.map((item) => (item.id === updated.id ? updated : item))
		: [...registries.value, updated];
	invalidate();
}

async function refreshAll() {
	refreshing.value = true;
	try {
		registries.value = await registriesApi.refresh();
		invalidate();
		showSuccess(t('registries.refreshed'));
	} catch (error) {
		showError(error, t('registries.error.refresh'));
	} finally {
		refreshing.value = false;
	}
}

async function toggle(registry: RegistryEndpointDto, enabled: boolean) {
	try {
		replace(await registriesApi.update(registry.id, { enabled }));
	} catch (error) {
		showError(error, t('registries.error.save'));
	}
}

function openCreate() {
	editing.value = null;
	dialogOpen.value = true;
}

function openEdit(registry: RegistryEndpointDto) {
	editing.value = registry;
	dialogOpen.value = true;
}

async function remove(registry: RegistryEndpointDto) {
	const confirmed = await confirm({
		title: t('registries.delete.title'),
		message: t('registries.delete.message', { name: registry.name }),
		confirmLabel: t('registries.delete.confirm'),
	});
	if (!confirmed) return;
	try {
		await registriesApi.remove(registry.id);
		registries.value = registries.value.filter((item) => item.id !== registry.id);
		invalidate();
		showSuccess(t('registries.deleted'));
	} catch (error) {
		showError(error, t('registries.error.delete'));
	}
}
</script>

<template>
	<div>
		<PageHeader :title="t('registries.title')" :description="t('registries.description')">
			<template v-if="isOwner" #actions>
				<N8nButton
					variant="outline"
					:loading="refreshing"
					data-test-id="registries-refresh"
					@click="refreshAll"
				>
					{{ t('registries.refreshAll') }}
				</N8nButton>
				<N8nButton variant="solid" data-test-id="registries-add" @click="openCreate">
					{{ t('registries.add') }}
				</N8nButton>
			</template>
		</PageHeader>

		<N8nCallout v-if="!isOwner" theme="info" :class="$style.notice">
			{{ t('registries.memberNotice') }}
		</N8nCallout>

		<N8nLoading v-if="loading" :rows="4" />
		<N8nTableBase v-else data-test-id="registries-table">
			<thead>
				<tr>
					<th>{{ t('registries.column.name') }}</th>
					<th>{{ t('registries.column.priority') }}</th>
					<th>{{ t('registries.column.enabled') }}</th>
					<th>{{ t('registries.column.entries') }}</th>
					<th>{{ t('registries.column.lastFetch') }}</th>
					<th>{{ t('registries.column.status') }}</th>
					<th v-if="isOwner" />
				</tr>
			</thead>
			<tbody>
				<tr v-for="registry in sorted(registries)" :key="registry.id" data-test-id="registry-row">
					<td>
						<div :class="$style.name">
							<div :class="$style.nameRow">
								<N8nText bold>{{ registry.name }}</N8nText>
								<N8nBadge v-if="registry.builtIn" variant="primary" size="xsmall">
									{{ t('registries.builtIn') }}
								</N8nBadge>
							</div>
							<N8nText size="small" color="text-light" :class="$style.url">
								{{ registry.url }}
							</N8nText>
						</div>
					</td>
					<td>{{ registry.priority }}</td>
					<td>
						<N8nSwitch
							:model-value="registry.enabled"
							:disabled="!isOwner"
							:aria-label="t('registries.column.enabled')"
							data-test-id="registry-enabled"
							@update:model-value="toggle(registry, $event)"
						/>
					</td>
					<td>{{ registry.entryCount }}</td>
					<td>{{ formatDateTime(registry.lastFetchedAt) }}</td>
					<td :class="$style.statusCell">
						<div :class="$style.status">
							<N8nBadge
								v-if="!registry.lastError && registry.entryErrors.length === 0"
								variant="success"
								leading-icon="circle-check"
							>
								{{ t('registries.status.ok') }}
							</N8nBadge>
							<N8nText
								v-if="registry.lastError"
								size="small"
								color="danger"
								data-test-id="registry-error"
							>
								{{ registry.lastError }}
							</N8nText>
							<N8nText
								v-for="entryError in registry.entryErrors"
								:key="entryError.slug"
								size="small"
								color="danger"
								data-test-id="registry-entry-error"
							>
								{{ t('registries.entryError', entryError) }}
							</N8nText>
						</div>
					</td>
					<td v-if="isOwner">
						<div :class="$style.rowActions">
							<N8nIconButton
								icon="pencil"
								variant="ghost"
								:aria-label="t('generic.edit')"
								:title="t('generic.edit')"
								data-test-id="registry-edit"
								@click="openEdit(registry)"
							/>
							<N8nIconButton
								v-if="!registry.builtIn"
								icon="trash-2"
								variant="ghost"
								:aria-label="t('generic.delete')"
								:title="t('generic.delete')"
								data-test-id="registry-delete"
								@click="remove(registry)"
							/>
						</div>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>

		<RegistryDialog v-model:open="dialogOpen" :registry="editing" @saved="replace" />
	</div>
</template>

<style module>
.notice {
	margin-bottom: var(--spacing--md);
}

.name {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.nameRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.url {
	font-family: var(--font-family--monospace);
}

.statusCell {
	white-space: normal;
}

.status {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	max-width: 360px;
}

.rowActions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--4xs);
}
</style>
