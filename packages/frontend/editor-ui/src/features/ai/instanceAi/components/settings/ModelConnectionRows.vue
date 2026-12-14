<script setup lang="ts">
import type { InstanceAiProviderConnection } from '@n8n/api-types';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nText,
	N8nTooltip,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { truncate } from '@n8n/utils/string/truncate';
import { useModelConnectionLabels } from '@/features/ai/instanceAi/composables/useModelConnectionLabels';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';

type ConnectionAction = 'set-active' | 'change-model' | 'edit' | 'delete';

/** A longer model name shows in full in a tooltip. */
const MODEL_NAME_LENGTH = 40;
/** The provider icon fits the visual box of a settings row. */
const ICON_SIZE = 20;

const props = defineProps<{
	connections: InstanceAiProviderConnection[];
	/** The connection that the Assistant runs on. */
	activeId: string | null;
	/** The user can add, edit and delete connections. */
	canManage: boolean;
}>();

const emit = defineEmits<{
	'set-active': [id: string];
	'change-model': [id: string];
	edit: [id: string];
	delete: [id: string];
}>();

const i18n = useI18n();
const { connectionLabel, connectionDescription } = useModelConnectionLabels();

/** The items that the user may use. A user without credential rights can only set the model. */
function menuItems(id: string): Array<DropdownMenuItemProps<ConnectionAction>> {
	const active = id === props.activeId;
	const items: Array<DropdownMenuItemProps<ConnectionAction>> = [
		active
			? {
					id: 'change-model',
					label: i18n.baseText('settings.n8nAgent.modelConnections.menu.changeModel'),
					icon: { type: 'icon', value: 'sparkles' },
					testId: 'n8n-agent-model-connection-change-model',
				}
			: {
					id: 'set-active',
					label: i18n.baseText('settings.n8nAgent.modelConnections.menu.setActive'),
					icon: { type: 'icon', value: 'circle-check' },
					testId: 'n8n-agent-model-connection-set-active',
				},
	];
	if (!props.canManage) return items;
	return [
		...items,
		{
			id: 'edit',
			label: i18n.baseText('settings.n8nAgent.modelConnections.menu.edit'),
			icon: { type: 'icon', value: 'pen' },
			testId: 'n8n-agent-model-connection-edit',
		},
		{
			id: 'delete',
			label: i18n.baseText('settings.n8nAgent.modelConnections.menu.delete'),
			icon: { type: 'icon', value: 'trash-2' },
			testId: 'n8n-agent-model-connection-delete',
			divided: true,
			disabled: active,
			hoverTooltip: active
				? i18n.baseText('settings.n8nAgent.modelConnections.menu.deleteActive')
				: undefined,
		},
	];
}

function onAction(id: string, action: ConnectionAction) {
	if (action === 'set-active') emit('set-active', id);
	else if (action === 'change-model') emit('change-model', id);
	else if (action === 'edit') emit('edit', id);
	else emit('delete', id);
}

/** A click on a row opens the connection. Without credential rights, it opens the model of the connection. */
function onRowClick(id: string) {
	if (props.canManage) emit('edit', id);
	else if (id === props.activeId) emit('change-model', id);
	else emit('set-active', id);
}
</script>

<template>
	<N8nSettingsRowGroup data-test-id="n8n-agent-model-connections">
		<!-- The title prop names the row for a screen reader. The info slot shows it with the status. -->
		<N8nSettingsRow
			v-for="connection in connections"
			:key="connection.id"
			:title="connectionLabel(connection)"
			show-visual
			clickable
			:data-test-id="`n8n-agent-model-connection-${connection.id}`"
			@click="onRowClick(connection.id)"
		>
			<template #visual>
				<CredentialIcon :credential-type-name="connection.type" :size="ICON_SIZE" />
			</template>
			<template #info>
				<span :class="$style.titleWithStatus">
					<N8nText bold size="medium" color="text-dark" :class="$style.ellipsis">
						{{ connectionLabel(connection) }}
					</N8nText>
					<!-- The status of the encryption keys page: a check icon and the word -->
					<span
						v-if="connection.id === activeId"
						:class="$style.status"
						data-test-id="n8n-agent-model-connection-active"
					>
						<N8nIcon icon="status-completed" color="success" size="large" />
						<N8nText size="small" color="text-dark">
							{{ i18n.baseText('instanceAi.modelConnections.status.active') }}
						</N8nText>
					</span>
				</span>
				<N8nText size="small" color="text-light" :class="$style.ellipsis">
					{{ connectionDescription(connection) }}
				</N8nText>
			</template>
			<template #action>
				<span :class="$style.actions">
					<N8nTooltip
						:content="connection.modelName ?? ''"
						:disabled="(connection.modelName ?? '').length <= MODEL_NAME_LENGTH"
						placement="top"
					>
						<N8nText
							size="small"
							:color="connection.modelName ? 'text-dark' : 'text-light'"
							:class="$style.ellipsis"
							data-test-id="n8n-agent-model-connection-model"
						>
							{{
								connection.modelName
									? truncate(connection.modelName, MODEL_NAME_LENGTH)
									: i18n.baseText('settings.n8nAgent.modelConnections.noModel')
							}}
						</N8nText>
					</N8nTooltip>
					<N8nDropdownMenu
						:items="menuItems(connection.id)"
						placement="bottom-end"
						:data-test-id="`n8n-agent-model-connection-menu-${connection.id}`"
						@select="onAction(connection.id, $event)"
					>
						<template #trigger>
							<N8nButton
								variant="ghost"
								size="small"
								icon="ellipsis"
								icon-only
								:aria-label="
									i18n.baseText('settings.n8nAgent.modelConnections.menu.ariaLabel', {
										interpolate: { name: connectionLabel(connection) },
									})
								"
							/>
						</template>
					</N8nDropdownMenu>
				</span>
			</template>
		</N8nSettingsRow>
	</N8nSettingsRowGroup>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

// The row gives the layout. These rules only put the status beside the name
// and the menu beside the model.
.titleWithStatus {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.status {
	display: inline-flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--3xs);
}

.actions {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.ellipsis {
	min-width: 0;

	@include utils.utils-ellipsis;
}
</style>
