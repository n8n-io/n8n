<script lang="ts" setup>
/** Prototype: self-healing configurations with sample data, for instances without the Assistant. */
import { ref } from 'vue';
import {
	N8nActionToggle,
	N8nButton,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const i18n = useI18n();

type Configuration = {
	id: string;
	scope: string;
	people: string[];
	lastActivity: string | null;
	active: boolean;
};

const configurations = ref<Configuration[]>([
	{
		id: 'critical',
		scope: i18n.baseText('selfHealing.config.selectedCount', {
			adjustToNumber: 3,
			interpolate: { count: '3' },
		}),
		people: ['Jan Ostrowka', 'Maya Chen'],
		lastActivity: '2 hours ago',
		active: true,
	},
	{
		id: 'rest',
		scope: i18n.baseText('selfHealing.config.allOther'),
		people: ['Maya Chen'],
		lastActivity: null,
		active: false,
	},
]);

const actions = [
	{ label: i18n.baseText('generic.edit'), value: 'edit' },
	{ label: i18n.baseText('generic.delete'), value: 'delete' },
];

function onAction(configuration: Configuration, action: string) {
	if (action === 'delete') {
		configurations.value = configurations.value.filter(({ id }) => id !== configuration.id);
	}
}

const describe = (configuration: Configuration) =>
	[
		`${i18n.baseText('selfHealing.config.peopleToNotify')}: ${configuration.people.join(', ')}`,
		configuration.lastActivity
			? `${i18n.baseText('selfHealing.config.lastActivity')} ${configuration.lastActivity}`
			: i18n.baseText('selfHealing.config.noActivity'),
	].join(' · ');
</script>

<template>
	<N8nSettingsSection data-test-id="project-self-healing-prototype">
		<template #title>
			<div :class="$style.toolbar">
				<N8nText size="small" color="text-light">
					{{ configurations.length }}
					{{ configurations.length === 1 ? 'configuration' : 'configurations' }}
				</N8nText>
				<N8nButton variant="outline" size="small">
					<template #icon><N8nIcon icon="plus" size="small" /></template>
					{{ i18n.baseText('selfHealing.config.create') }}
				</N8nButton>
			</div>
		</template>

		<N8nSettingsRowGroup>
			<N8nSettingsRow
				v-for="configuration in configurations"
				:key="configuration.id"
				:title="configuration.scope"
				:description="describe(configuration)"
				:data-test-id="`project-self-healing-${configuration.id}`"
			>
				<template #action>
					<div :class="$style.actions">
						<N8nSwitch
							v-model="configuration.active"
							:aria-label="`${i18n.baseText('selfHealing.config.active')}: ${configuration.scope}`"
						/>
						<N8nActionToggle
							:actions="actions"
							:aria-label="`Actions for ${configuration.scope}`"
							@action="onAction(configuration, $event)"
						/>
					</div>
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>

		<N8nText size="small" color="text-light" tag="p">
			{{ i18n.baseText('selfHealing.config.costCredits') }}
		</N8nText>
	</N8nSettingsSection>
</template>

<style lang="scss" module>
.toolbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.actions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
