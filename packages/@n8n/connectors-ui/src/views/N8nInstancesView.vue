<script setup lang="ts">
import type { N8nInstanceDto, TestResultDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nIconButton,
	N8nLoading,
	N8nTableBase,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { instancesApi } from '@/api';
import EmptyMessage from '@/components/EmptyMessage.vue';
import N8nInstanceDialog from '@/components/N8nInstanceDialog.vue';
import PageHeader from '@/components/PageHeader.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { formatDateTime } from '@/utils/format';

const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const instances = ref<N8nInstanceDto[]>([]);
const loading = ref(true);
const dialogOpen = ref(false);
const testing = ref<string | null>(null);
const testResults = ref<Record<string, TestResultDto>>({});

onMounted(async () => {
	try {
		instances.value = await instancesApi.list();
	} catch (error) {
		showError(error, t('instances.error.load'));
	} finally {
		loading.value = false;
	}
});

function onCreated(instance: N8nInstanceDto) {
	instances.value = [...instances.value, instance];
	void test(instance);
}

async function test(instance: N8nInstanceDto) {
	testing.value = instance.id;
	try {
		const result = await instancesApi.test(instance.id);
		testResults.value = { ...testResults.value, [instance.id]: result };
		if (result.ok) showSuccess(t('instances.test.ok', { name: instance.name }));
		else showError(result.message ?? '', t('instances.test.failed', { name: instance.name }));
	} catch (error) {
		testResults.value = {
			...testResults.value,
			[instance.id]: { ok: false, message: error instanceof Error ? error.message : String(error) },
		};
		showError(error, t('instances.test.failed', { name: instance.name }));
	} finally {
		testing.value = null;
	}
}

async function remove(instance: N8nInstanceDto) {
	const confirmed = await confirm({
		title: t('instances.delete.title'),
		message: t('instances.delete.message', { name: instance.name }),
		confirmLabel: t('instances.delete.confirm'),
	});
	if (!confirmed) return;
	try {
		await instancesApi.remove(instance.id);
		instances.value = instances.value.filter((item) => item.id !== instance.id);
		showSuccess(t('instances.deleted'));
	} catch (error) {
		showError(error, t('instances.error.delete'));
	}
}
</script>

<template>
	<div>
		<PageHeader :title="t('instances.title')" :description="t('instances.description')">
			<template #actions>
				<N8nButton data-test-id="instances-add" @click="dialogOpen = true">
					{{ t('instances.add') }}
				</N8nButton>
			</template>
		</PageHeader>

		<N8nLoading v-if="loading" :rows="3" />
		<EmptyMessage v-else-if="instances.length === 0" :message="t('instances.empty')">
			<N8nButton variant="outline" @click="dialogOpen = true">{{ t('instances.add') }}</N8nButton>
		</EmptyMessage>
		<N8nTableBase v-else data-test-id="instances-table">
			<thead>
				<tr>
					<th>{{ t('instances.column.name') }}</th>
					<th>{{ t('instances.column.url') }}</th>
					<th>{{ t('instances.column.created') }}</th>
					<th>{{ t('instances.column.status') }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr v-for="instance in instances" :key="instance.id" data-test-id="instance-row">
					<td>
						<N8nText bold>{{ instance.name }}</N8nText>
					</td>
					<td>
						<code>{{ instance.url }}</code>
					</td>
					<td>{{ formatDateTime(instance.createdAt) }}</td>
					<td>
						<N8nTooltip
							v-if="testResults[instance.id]"
							:content="testResults[instance.id].message ?? undefined"
							:disabled="!testResults[instance.id].message"
						>
							<N8nBadge
								:variant="testResults[instance.id].ok ? 'success' : 'danger'"
								:leading-icon="testResults[instance.id].ok ? 'circle-check' : 'triangle-alert'"
							>
								{{ testResults[instance.id].ok ? t('test.ok') : t('test.failed') }}
							</N8nBadge>
						</N8nTooltip>
						<N8nBadge v-else variant="subtle">{{ t('test.notTested') }}</N8nBadge>
					</td>
					<td>
						<div :class="$style.rowActions">
							<N8nButton
								variant="outline"
								size="small"
								:loading="testing === instance.id"
								data-test-id="instance-test"
								@click="test(instance)"
							>
								{{ t('generic.test') }}
							</N8nButton>
							<N8nIconButton
								icon="trash-2"
								variant="ghost"
								:aria-label="t('generic.delete')"
								:title="t('generic.delete')"
								data-test-id="instance-delete"
								@click="remove(instance)"
							/>
						</div>
					</td>
				</tr>
			</tbody>
		</N8nTableBase>

		<N8nInstanceDialog v-model:open="dialogOpen" @created="onCreated" />
	</div>
</template>

<style module>
.rowActions {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--spacing--4xs);
}
</style>
