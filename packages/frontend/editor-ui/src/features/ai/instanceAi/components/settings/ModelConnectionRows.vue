<script setup lang="ts">
import type { InstanceAiProviderConnection } from '@n8n/api-types';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useModelConnectionLabels } from '@/features/ai/instanceAi/composables/useModelConnectionLabels';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';

type ConnectionAction = 'set-active' | 'change-model' | 'edit' | 'delete';

/** The provider icon fits the visual box of a settings row. */
const ICON_SIZE = 20;

const props = defineProps<{
	connections: InstanceAiProviderConnection[];
	/** The connection that the Assistant runs on. */
	activeId: string | null;
	/** The user can add, edit and delete connections. */
	canManage: boolean;
}>();

const emit = defineEmits<{ action: [action: ConnectionAction, id: string] }>();

const i18n = useI18n();
const { connectionLabel, connectionDescription, isSupportedConnection } =
	useModelConnectionLabels();

/** The user can edit a connection of a type that the form can show. */
function canEdit(connection: InstanceAiProviderConnection): boolean {
	return props.canManage && isSupportedConnection(connection);
}

/** The items that the user may use. A user without credential rights can only set the model. */
function menuItems(
	connection: InstanceAiProviderConnection,
): Array<DropdownMenuItemProps<ConnectionAction>> {
	const active = connection.id === props.activeId;
	const items: Array<DropdownMenuItemProps<ConnectionAction>> = [
		active
			? {
					id: 'change-model',
					label: i18n.baseText('instanceAi.modelConnections.title.changeModel'),
					icon: { type: 'icon', value: 'sparkles' },
					testId: 'n8n-agent-model-connection-change-model',
				}
			: {
					id: 'set-active',
					label: i18n.baseText('instanceAi.modelConnections.title.setActive'),
					icon: { type: 'icon', value: 'circle-check' },
					testId: 'n8n-agent-model-connection-set-active',
				},
	];
	if (canEdit(connection)) {
		items.push({
			id: 'edit',
			label: i18n.baseText('instanceAi.modelConnections.title.edit'),
			icon: { type: 'icon', value: 'pen' },
			testId: 'n8n-agent-model-connection-edit',
		});
	}
	if (props.canManage) {
		items.push({
			id: 'delete',
			label: i18n.baseText('generic.delete'),
			icon: { type: 'icon', value: 'trash-2' },
			testId: 'n8n-agent-model-connection-delete',
			divided: true,
			disabled: active,
			hoverTooltip: active
				? i18n.baseText('settings.n8nAgent.modelConnections.menu.deleteActive')
				: undefined,
		});
	}
	return items;
}

/** A click on a row opens the connection. When the user cannot edit it, it opens the model of the connection. */
function onRowClick(connection: InstanceAiProviderConnection) {
	const model = connection.id === props.activeId ? 'change-model' : 'set-active';
	emit('action', canEdit(connection) ? 'edit' : model, connection.id);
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
			@click="onRowClick(connection)"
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
					<!-- The ellipsis can cut a long model name, and the title has it in full -->
					<N8nText
						size="small"
						:color="connection.modelName ? 'text-dark' : 'text-light'"
						:class="$style.ellipsis"
						:title="connection.modelName ?? undefined"
						data-test-id="n8n-agent-model-connection-model"
					>
						{{
							connection.modelName || i18n.baseText('settings.n8nAgent.modelConnections.noModel')
						}}
					</N8nText>
					<N8nDropdownMenu
						:items="menuItems(connection)"
						placement="bottom-end"
						:data-test-id="`n8n-agent-model-connection-menu-${connection.id}`"
						@select="emit('action', $event, connection.id)"
					>
						<template #trigger>
							<N8nButton
								variant="ghost"
								size="small"
								icon="ellipsis"
								icon-only
								:class="$style.menu"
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

// A long model name must not squeeze the menu button
.menu {
	flex-shrink: 0;
}

.ellipsis {
	min-width: 0;

	@include utils.utils-ellipsis;
}
</style>
