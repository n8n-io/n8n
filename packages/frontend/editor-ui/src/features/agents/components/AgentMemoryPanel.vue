<script setup lang="ts">
import { computed, ref } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIconButton,
	N8nInput,
	N8nText,
	N8nSwitch,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import {
	DEFAULT_MONGODB_MEMORY_COLLECTION_NAME,
	DEFAULT_POSTGRES_MEMORY_TABLE_NAME,
	DEFAULT_REDIS_MEMORY_KEY_PREFIX,
	DEFAULT_REDIS_MEMORY_TTL_SECONDS,
	MANAGED_CREDENTIAL_TOKEN,
	type AgentMemoryStorageType,
	type ExternalMemoryStorageConfig,
} from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import CredentialPicker from '@/features/credentials/components/CredentialPicker/CredentialPicker.vue';
import { AGENT_EPISODIC_MEMORY_CREDENTIAL_TYPE } from '../constants';
import { useAgentProjectId } from '../composables/useAgentProjectId';
import AgentMemoryGuidanceModal, { type AgentMemoryGuidance } from './AgentMemoryGuidanceModal.vue';
import AgentPanel from './AgentPanel.vue';

import type { AgentJsonConfig } from '../types';
import shared from '../styles/agent-panel.module.scss';

const EXTERNAL_STORAGE_CREDENTIAL_META: Record<
	Exclude<AgentMemoryStorageType, 'n8n'>,
	{ credentialType: string; appName: string }
> = {
	postgres: { credentialType: 'postgres', appName: 'Postgres' },
	redis: { credentialType: 'redis', appName: 'Redis' },
	mongodb: { credentialType: 'mongoDb', appName: 'MongoDB' },
};

const props = withDefaults(
	defineProps<{ config: AgentJsonConfig | null; disabled?: boolean; embedded?: boolean }>(),
	{
		disabled: false,
		embedded: false,
	},
);
const emit = defineEmits<{ 'update:config': [changes: Partial<AgentJsonConfig>] }>();

const i18n = useI18n();
const credentialDialogOpen = ref(false);
const guidanceDialogOpen = ref(false);
const settingsStore = useSettingsStore();
const projectId = useAgentProjectId();

const storageType = computed<AgentMemoryStorageType>(() => props.config?.memory?.storage ?? 'n8n');
const externalStorage = computed<ExternalMemoryStorageConfig | null>(
	() => props.config?.memory?.externalStorage ?? null,
);
const externalCredentialMeta = computed(() =>
	storageType.value === 'n8n' ? null : EXTERNAL_STORAGE_CREDENTIAL_META[storageType.value],
);

const storageOptions = computed(() => [
	{
		value: 'n8n' as const,
		label: i18n.baseText('agents.builder.memory.storage.option.n8n' as BaseTextKey),
	},
	{
		value: 'postgres' as const,
		label: i18n.baseText('agents.builder.memory.storage.option.postgres' as BaseTextKey),
	},
	{
		value: 'redis' as const,
		label: i18n.baseText('agents.builder.memory.storage.option.redis' as BaseTextKey),
	},
	{
		value: 'mongodb' as const,
		label: i18n.baseText('agents.builder.memory.storage.option.mongodb' as BaseTextKey),
	},
]);

const episodicMemory = computed(() => props.config?.memory?.episodicMemory ?? null);
const episodicMemoryEnabled = computed(() => episodicMemory.value?.enabled === true);
const episodicMemoryGuidance = computed(() => {
	const memory = episodicMemory.value;
	return memory?.enabled === true ? memory.guidance : undefined;
});
const episodicMemoryCredentialId = computed(() => {
	const memory = episodicMemory.value;
	return memory?.enabled === true ? memory.credential : null;
});
const isAiAssistantProxyEnabled = computed(
	() => settingsStore.moduleSettings.agents?.proxyEnabled === true,
);

function buildEnabledMemoryConfig() {
	const existingMemory = props.config?.memory;

	return {
		...existingMemory,
		enabled: true,
		storage: existingMemory?.storage ?? ('n8n' as const),
	};
}

function defaultExternalStorage(
	type: Exclude<AgentMemoryStorageType, 'n8n'>,
): ExternalMemoryStorageConfig {
	switch (type) {
		case 'postgres':
			return {
				type: 'postgres',
				credential: '',
				tableName: DEFAULT_POSTGRES_MEMORY_TABLE_NAME,
			};
		case 'mongodb':
			return {
				type: 'mongodb',
				credential: '',
				collectionName: DEFAULT_MONGODB_MEMORY_COLLECTION_NAME,
				databaseName: '',
			};
		case 'redis':
			return {
				type: 'redis',
				credential: '',
				keyPrefix: DEFAULT_REDIS_MEMORY_KEY_PREFIX,
				ttlSeconds: DEFAULT_REDIS_MEMORY_TTL_SECONDS,
			};
	}
}

function onStorageTypeChange(nextType: AgentMemoryStorageType) {
	const base = buildEnabledMemoryConfig();
	if (nextType === 'n8n') {
		const { externalStorage: _removed, ...rest } = base;
		emit('update:config', {
			memory: {
				...rest,
				storage: 'n8n',
			},
		});
		return;
	}

	const existingMatches = base.externalStorage?.type === nextType ? base.externalStorage : null;
	emit('update:config', {
		memory: {
			...base,
			storage: nextType,
			externalStorage: existingMatches ?? defaultExternalStorage(nextType),
		},
	});
}

function updateExternalStorage(
	updater: (current: ExternalMemoryStorageConfig) => ExternalMemoryStorageConfig,
) {
	if (storageType.value === 'n8n') return;
	const current =
		externalStorage.value?.type === storageType.value
			? externalStorage.value
			: defaultExternalStorage(storageType.value);
	emit('update:config', {
		memory: {
			...buildEnabledMemoryConfig(),
			storage: storageType.value,
			externalStorage: updater(current),
		},
	});
}

function onExternalCredentialSelected(credentialId: string) {
	updateExternalStorage((current) => ({ ...current, credential: credentialId }));
}

function onPostgresTableNameChange(value: string) {
	updateExternalStorage((current) =>
		current.type === 'postgres' ? { ...current, tableName: value } : current,
	);
}

function onMongoCollectionNameChange(value: string) {
	updateExternalStorage((current) =>
		current.type === 'mongodb' ? { ...current, collectionName: value } : current,
	);
}

function onMongoDatabaseNameChange(value: string) {
	updateExternalStorage((current) =>
		current.type === 'mongodb' ? { ...current, databaseName: value } : current,
	);
}

function onRedisKeyPrefixChange(value: string) {
	updateExternalStorage((current) =>
		current.type === 'redis' ? { ...current, keyPrefix: value } : current,
	);
}

function onRedisTtlChange(value: string | number) {
	const parsed = Number.parseInt(String(value), 10);
	const ttlSeconds = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
	updateExternalStorage((current) =>
		current.type === 'redis' ? { ...current, ttlSeconds } : current,
	);
}

function enableEpisodicMemory(credentialId: string) {
	const existingMemory = props.config?.memory;
	const existingEpisodicMemory = existingMemory?.episodicMemory;
	emit('update:config', {
		memory: {
			...buildEnabledMemoryConfig(),
			episodicMemory: {
				...(existingEpisodicMemory?.enabled === true ? existingEpisodicMemory : {}),
				enabled: true,
				credential: credentialId,
			},
		},
	});
}

function disableEpisodicMemory() {
	emit('update:config', {
		memory: {
			...buildEnabledMemoryConfig(),
			episodicMemory: { enabled: false },
		},
	});
}

function onGuidanceSave(guidance: AgentMemoryGuidance | undefined) {
	const existingEpisodicMemory = episodicMemory.value;
	if (existingEpisodicMemory?.enabled !== true) return;
	const { guidance: _, ...rest } = existingEpisodicMemory;
	emit('update:config', {
		memory: {
			...buildEnabledMemoryConfig(),
			episodicMemory: guidance ? { ...rest, guidance } : rest,
		},
	});
}

function onCredentialSelected(credentialId: string) {
	enableEpisodicMemory(credentialId);
	credentialDialogOpen.value = false;
}

function onEpisodicMemoryToggle(enabled: boolean) {
	if (!enabled) {
		disableEpisodicMemory();
		return;
	}

	if (isAiAssistantProxyEnabled.value) {
		enableEpisodicMemory(MANAGED_CREDENTIAL_TOKEN);
		return;
	}

	credentialDialogOpen.value = true;
}
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agents.builder.memory.title')"
		:description="i18n.baseText('agents.builder.memory.description')"
	>
		<template #header-actions>
			<N8nText step="sm" color="text-light">
				{{ i18n.baseText('agents.builder.memory.alwaysOn') }}
			</N8nText>
		</template>

		<div :class="shared.settingRow">
			<div :class="shared.settingLabel">
				<N8nText step="sm" bold :class="shared.dataEntryLabel">
					{{ i18n.baseText('agents.builder.memory.storage.label' as BaseTextKey) }}
				</N8nText>
				<N8nText step="sm" color="text-light">
					{{ i18n.baseText('agents.builder.memory.storage.hint' as BaseTextKey) }}
				</N8nText>
			</div>
			<div :class="[shared.settingControl, $style.storageSelect]">
				<N8nSelect
					:model-value="storageType"
					size="small"
					:disabled="props.disabled"
					data-testid="agent-memory-storage-select"
					@update:model-value="(value) => onStorageTypeChange(value as AgentMemoryStorageType)"
				>
					<N8nOption
						v-for="option in storageOptions"
						:key="option.value"
						:value="option.value"
						:label="option.label"
					/>
				</N8nSelect>
			</div>
		</div>

		<div
			v-if="externalCredentialMeta && externalStorage"
			:class="$style.externalStorageConfig"
			data-testid="agent-memory-external-storage-config"
		>
			<div :class="$style.fieldRow">
				<N8nText step="sm" bold :class="shared.dataEntryLabel">
					{{ i18n.baseText('agents.builder.memory.storage.credential.label' as BaseTextKey) }}
				</N8nText>
				<CredentialPicker
					:key="externalCredentialMeta.credentialType"
					:app-name="externalCredentialMeta.appName"
					size="small"
					button-size="small"
					:credential-type="externalCredentialMeta.credentialType"
					:selected-credential-id="externalStorage.credential || null"
					:project-id="projectId"
					:show-delete="false"
					:hide-create-new="false"
					teleported
					credential-modal-append-to-body
					data-testid="agent-memory-external-credential-picker"
					@credential-selected="onExternalCredentialSelected"
				/>
			</div>

			<template v-if="externalStorage.type === 'postgres'">
				<div :class="$style.fieldRow">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{
							i18n.baseText('agents.builder.memory.storage.postgres.tableName.label' as BaseTextKey)
						}}
					</N8nText>
					<N8nInput
						:model-value="externalStorage.tableName"
						size="small"
						:disabled="props.disabled"
						:placeholder="DEFAULT_POSTGRES_MEMORY_TABLE_NAME"
						data-testid="agent-memory-postgres-table-name"
						@update:model-value="onPostgresTableNameChange"
					/>
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText('agents.builder.memory.storage.postgres.tableName.hint' as BaseTextKey)
						}}
					</N8nText>
				</div>
			</template>

			<template v-else-if="externalStorage.type === 'mongodb'">
				<div :class="$style.fieldRow">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{
							i18n.baseText(
								'agents.builder.memory.storage.mongodb.collectionName.label' as BaseTextKey,
							)
						}}
					</N8nText>
					<N8nInput
						:model-value="externalStorage.collectionName"
						size="small"
						:disabled="props.disabled"
						:placeholder="DEFAULT_MONGODB_MEMORY_COLLECTION_NAME"
						data-testid="agent-memory-mongodb-collection-name"
						@update:model-value="onMongoCollectionNameChange"
					/>
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText(
								'agents.builder.memory.storage.mongodb.collectionName.hint' as BaseTextKey,
							)
						}}
					</N8nText>
				</div>
				<div :class="$style.fieldRow">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{
							i18n.baseText(
								'agents.builder.memory.storage.mongodb.databaseName.label' as BaseTextKey,
							)
						}}
					</N8nText>
					<N8nInput
						:model-value="externalStorage.databaseName ?? ''"
						size="small"
						:disabled="props.disabled"
						:placeholder="
							i18n.baseText(
								'agents.builder.memory.storage.mongodb.databaseName.placeholder' as BaseTextKey,
							)
						"
						data-testid="agent-memory-mongodb-database-name"
						@update:model-value="onMongoDatabaseNameChange"
					/>
				</div>
			</template>

			<template v-else-if="externalStorage.type === 'redis'">
				<div :class="$style.fieldRow">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{
							i18n.baseText('agents.builder.memory.storage.redis.keyPrefix.label' as BaseTextKey)
						}}
					</N8nText>
					<N8nInput
						:model-value="externalStorage.keyPrefix"
						size="small"
						:disabled="props.disabled"
						:placeholder="DEFAULT_REDIS_MEMORY_KEY_PREFIX"
						data-testid="agent-memory-redis-key-prefix"
						@update:model-value="onRedisKeyPrefixChange"
					/>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('agents.builder.memory.storage.redis.keyPrefix.hint' as BaseTextKey) }}
					</N8nText>
				</div>
				<div :class="$style.fieldRow">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">
						{{
							i18n.baseText('agents.builder.memory.storage.redis.ttlSeconds.label' as BaseTextKey)
						}}
					</N8nText>
					<N8nInput
						:model-value="externalStorage.ttlSeconds"
						type="number"
						:min="0"
						size="small"
						:disabled="props.disabled"
						data-testid="agent-memory-redis-ttl-seconds"
						@update:model-value="onRedisTtlChange"
					/>
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText('agents.builder.memory.storage.redis.ttlSeconds.hint' as BaseTextKey)
						}}
					</N8nText>
				</div>
			</template>
		</div>

		<div :class="shared.settingRow">
			<div :class="shared.settingLabel">
				<N8nText step="sm" bold :class="shared.dataEntryLabel">
					{{ i18n.baseText('agents.builder.memory.episodicMemory.label') }}
				</N8nText>
				<N8nText step="sm" color="text-light">
					{{ i18n.baseText('agents.builder.memory.episodicMemory.hint') }}
				</N8nText>
				<N8nButton
					v-if="episodicMemoryEnabled && !isAiAssistantProxyEnabled"
					variant="ghost"
					size="small"
					:disabled="props.disabled"
					:class="$style.changeCredentialButton"
					data-testid="agent-episodic-memory-change-credential"
					@click="credentialDialogOpen = true"
				>
					{{
						i18n.baseText('agents.builder.memory.episodicMemory.changeCredential' as BaseTextKey)
					}}
				</N8nButton>
			</div>
			<div :class="[shared.settingControl, $style.episodicControls]">
				<N8nSwitch
					:model-value="episodicMemoryEnabled"
					:disabled="props.disabled"
					data-testid="agent-episodic-memory-toggle"
					@update:model-value="(value) => onEpisodicMemoryToggle(Boolean(value))"
				/>
				<N8nIconButton
					v-if="episodicMemoryEnabled"
					icon="chevron-right"
					variant="ghost"
					size="small"
					:disabled="props.disabled"
					:aria-label="i18n.baseText('agents.builder.memory.episodicMemory.guidance.open')"
					data-testid="agent-episodic-memory-guidance-open"
					@click="guidanceDialogOpen = true"
				/>
			</div>
		</div>
		<AgentMemoryGuidanceModal
			v-model:open="guidanceDialogOpen"
			:guidance="episodicMemoryGuidance"
			:disabled="props.disabled"
			@save="onGuidanceSave"
		/>
		<N8nDialog
			:open="credentialDialogOpen"
			size="medium"
			@update:open="credentialDialogOpen = $event"
		>
			<N8nDialogHeader>
				<N8nDialogTitle>
					{{
						i18n.baseText(
							'agents.builder.memory.episodicMemory.credentialDialog.title' as BaseTextKey,
						)
					}}
				</N8nDialogTitle>
			</N8nDialogHeader>
			<N8nDialogBody>
				<div :class="$style.dialogContent">
					<div :class="$style.row">
						<div :class="$style.titleGroup">
							<N8nText step="sm" bold :class="shared.dataEntryLabel">
								{{
									i18n.baseText(
										'agents.builder.memory.episodicMemory.credential.label' as BaseTextKey,
									)
								}}
							</N8nText>
							<N8nText size="small" color="text-light">
								{{
									i18n.baseText(
										'agents.builder.memory.episodicMemory.credential.hint' as BaseTextKey,
									)
								}}
							</N8nText>
						</div>
						<div :class="$style.credentialPicker">
							<!-- Keep the dropdown outside the scrollable dialog body. -->
							<CredentialPicker
								app-name="OpenAI"
								size="medium"
								button-size="large"
								:credential-type="AGENT_EPISODIC_MEMORY_CREDENTIAL_TYPE"
								:selected-credential-id="episodicMemoryCredentialId"
								:project-id="projectId"
								:show-delete="false"
								:hide-create-new="false"
								teleported
								credential-modal-append-to-body
								:class="$style.credentialPicker"
								data-testid="agent-episodic-memory-credential-picker"
								@credential-selected="onCredentialSelected"
							/>
						</div>
					</div>
				</div>
			</N8nDialogBody>
		</N8nDialog>
	</AgentPanel>
</template>

<style module>
.container {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	height: 100%;
	overflow-y: auto;
	scrollbar-width: thin;
	scrollbar-color: var(--border-color) transparent;
}

.storageSelect {
	min-width: 160px;
}

.externalStorageConfig {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
	border: 1px solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
}

.fieldRow {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
}

.titleGroup {
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.dialogContent {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}

.dialogContent .row {
	flex-direction: column;
	align-items: stretch;
}

.dialogContent .credentialPicker {
	flex-basis: auto;
	width: 100%;
	max-width: none;
	margin-left: 0;
}

.credentialPicker input {
	min-height: 36px;
	height: 36px;
}

.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.changeCredentialButton {
	align-self: flex-start;
}

.episodicControls {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.credentialPicker {
	display: flex;
	flex: 0 1 280px;
	justify-content: flex-end;
	margin-left: auto;
	min-width: min(280px, 100%);
}

.credentialPicker > * {
	width: 100%;
}
</style>
