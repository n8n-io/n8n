<script setup lang="ts">
import type { N8nInstanceDto, TestResultDto } from '@n8n/connectors-manifest';
import {
	N8nBadge,
	N8nButton,
	N8nIconButton,
	N8nLink,
	N8nTableBase,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { onMounted, ref } from 'vue';

import { instancesApi } from '@/api';
import SectionCard from '@/components/SectionCard.vue';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';
import { reconnectInstance } from '@/utils/n8nInstances';

const emit = defineEmits<{
	/** Opens the import dialog, with this instance selected when one is given. */
	import: [instanceId?: string];
}>();

const { confirm } = useConfirm();
const { showError, showSuccess } = useToast();

const instances = ref<N8nInstanceDto[]>([]);
const loaded = ref(false);
const testing = ref<string | null>(null);
const reconnecting = ref<string | null>(null);
const testResults = ref<Record<string, TestResultDto>>({});

async function load() {
	try {
		instances.value = await instancesApi.list();
	} catch (error) {
		showError(error, t('instances.error.load'));
	} finally {
		loaded.value = true;
	}
}

onMounted(load);

async function test(instance: N8nInstanceDto, quiet = false) {
	testing.value = instance.id;
	try {
		const result = await instancesApi.test(instance.id);
		testResults.value = { ...testResults.value, [instance.id]: result };
		if (!quiet && result.ok) showSuccess(t('instances.test.ok', { name: instance.name }));
		else if (!result.ok) {
			showError(result.message ?? '', t('instances.test.failed', { name: instance.name }));
		}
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

async function reconnect(instance: N8nInstanceDto) {
	reconnecting.value = instance.id;
	try {
		await reconnectInstance(instance, '/connections');
	} catch (error) {
		showError(error, t('instances.reconnect.failed'));
		reconnecting.value = null;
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

/** Reloads the list, and tests an instance that the user just connected. */
async function refresh(testInstanceId?: string) {
	await load();
	const instance = instances.value.find((item) => item.id === testInstanceId);
	if (instance) await test(instance, true);
}

defineExpose({ refresh });
</script>

<template>
	<SectionCard
		v-if="loaded"
		:title="t('instances.title')"
		:description="t('instances.description')"
		data-test-id="instances-section"
	>
		<N8nText v-if="instances.length === 0" size="small" color="text-light">
			{{ t('instances.empty') }}
			<N8nLink size="small" data-test-id="instances-import" @click="emit('import')">
				{{ t('connections.import') }}
			</N8nLink>
		</N8nText>
		<N8nTableBase v-else data-test-id="instances-table">
			<thead>
				<tr>
					<th>{{ t('instances.column.name') }}</th>
					<th>{{ t('instances.column.url') }}</th>
					<th>{{ t('instances.column.access') }}</th>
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
					<td>
						<N8nBadge
							:variant="instance.authType === 'oauth' ? 'info' : 'subtle'"
							:leading-icon="instance.authType === 'oauth' ? 'user-check' : 'key-round'"
							data-test-id="instance-access"
						>
							{{
								instance.authType === 'oauth'
									? t('instances.access.oauth')
									: t('instances.access.apiKey')
							}}
						</N8nBadge>
					</td>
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
								size="small"
								variant="outline"
								data-test-id="instance-import"
								@click="emit('import', instance.id)"
							>
								{{ t('instances.importFrom') }}
							</N8nButton>
							<N8nButton
								v-if="instance.authType === 'oauth'"
								variant="ghost"
								size="small"
								:loading="reconnecting === instance.id"
								data-test-id="instance-reconnect"
								@click="reconnect(instance)"
							>
								{{ t('instances.reconnect') }}
							</N8nButton>
							<N8nButton
								variant="ghost"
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
	</SectionCard>
</template>

<style module>
.rowActions {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--spacing--4xs);
}
</style>
