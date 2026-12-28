<script lang="ts" setup>
import { computed, h, useCssModule, type FunctionalComponent } from 'vue';
import { ROLE } from '@n8n/api-types';
import { N8nCallout, N8nSelect2, type SelectValue } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { type SupportedProtocolType } from '../../sso.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import DefaultConditionRow from './DefaultConditionRow.vue';

export type RoleAssignmentSetting = 'manual' | 'instance' | 'instance_and_project';
export type RoleMappingMethodSetting = 'idp' | 'rules_in_n8n';

const roleAssignment = defineModel<RoleAssignmentSetting>('roleAssignment', {
	default: 'manual',
});
const mappingMethod = defineModel<RoleMappingMethodSetting>('mappingMethod', {
	default: 'idp',
});
const defaultInstanceRole = defineModel<string>('defaultInstanceRole', {
	default: ROLE.Member,
});

const { authProtocol, disabled = false } = defineProps<{
	authProtocol: SupportedProtocolType;
	disabled?: boolean;
}>();

const i18n = useI18n();
const canManage = useRBACStore().hasScope('provisioning:manage');
const showMappingMethod = computed(() => roleAssignment.value !== 'manual');
const showIdpInfoBox = computed(() => showMappingMethod.value && mappingMethod.value === 'idp');
const idpInfoText = computed(() =>
	roleAssignment.value === 'instance_and_project'
		? i18n.baseText('settings.sso.settings.roleMappingMethod.idp.instanceAndProjectInfo')
		: i18n.baseText('settings.sso.settings.roleMappingMethod.idp.instanceInfo'),
);

const roleAssignmentOptions = [
	{ value: 'manual', label: 'roleAssignment.manual', desc: 'roleAssignment.manual.description' },
	{
		value: 'instance',
		label: 'roleAssignment.instanceRoles',
		desc: 'roleAssignment.instanceRoles.description',
	},
	{
		value: 'instance_and_project',
		label: 'roleAssignment.instanceAndProjectRoles',
		desc: 'roleAssignment.instanceAndProjectRoles.description',
	},
];

const mappingMethodOptions = [
	{ value: 'idp', label: 'roleMappingMethod.idp', desc: 'roleMappingMethod.idp.description' },
	{
		value: 'rules_in_n8n',
		label: 'roleMappingMethod.rulesInN8n',
		desc: 'roleMappingMethod.rulesInN8n.description',
	},
];

const ssoKey = (key: string) => i18n.baseText(`settings.sso.settings.${key}` as BaseTextKey);

const roleAssignmentItems = computed(() =>
	roleAssignmentOptions.map((option) => ({
		value: option.value,
		label: ssoKey(option.label),
	})),
);

const mappingMethodItems = computed(() =>
	mappingMethodOptions.map((option) => ({
		value: option.value,
		label: ssoKey(option.label),
	})),
);

function roleAssignmentDescription(value: SelectValue | undefined) {
	const option = roleAssignmentOptions.find((entry) => entry.value === value);
	return option ? ssoKey(option.desc) : '';
}

function mappingMethodDescription(value: SelectValue | undefined) {
	const option = mappingMethodOptions.find((entry) => entry.value === value);
	return option ? ssoKey(option.desc) : '';
}

const style = useCssModule();

// Both selects show a title and a description. One renderer keeps that layout in one place.
const OptionLabel: FunctionalComponent<{ label: string; description: string }> = (props) => {
	const children = [h('span', { class: style.optionTitle }, props.label)];
	if (props.description) {
		children.push(h('span', { class: style.optionDescription }, props.description));
	}
	return h('div', { class: style.optionContent }, children);
};
</script>
<template>
	<div>
		<div :class="[shared.settingsItem, { [shared.settingsItemNoBorder]: !showMappingMethod }]">
			<div :class="shared.settingsItemLabel">
				<label>{{ ssoKey('roleAssignment.label') }}</label>
				<small>{{ ssoKey('roleAssignment.description') }}</small>
			</div>
			<div :class="shared.settingsItemControl">
				<N8nSelect2
					v-model="roleAssignment"
					:items="roleAssignmentItems"
					size="medium"
					:disabled="disabled || !canManage"
					data-test-id="role-assignment-select"
				>
					<template #item-label="{ item }">
						<OptionLabel :label="item.label" :description="roleAssignmentDescription(item.value)" />
					</template>
				</N8nSelect2>
			</div>
		</div>

		<div v-if="showMappingMethod" :class="shared.settingsItem">
			<div :class="shared.settingsItemLabel">
				<label>{{ ssoKey('roleMappingMethod.label') }}</label>
				<small>{{ ssoKey('roleMappingMethod.description') }}</small>
			</div>
			<div :class="shared.settingsItemControl">
				<N8nSelect2
					v-model="mappingMethod"
					:items="mappingMethodItems"
					size="medium"
					:disabled="disabled || !canManage"
					data-test-id="role-mapping-method-select"
				>
					<template #item-label="{ item }">
						<OptionLabel :label="item.label" :description="mappingMethodDescription(item.value)" />
					</template>
				</N8nSelect2>
			</div>
		</div>

		<template v-if="showIdpInfoBox">
			<div :class="$style.infoBox">
				<N8nCallout theme="custom" icon="info" :class="$style.callout">
					<div>
						{{ idpInfoText }}
					</div>
					<a
						:href="`https://docs.n8n.io/user-management/${authProtocol}/setup/`"
						target="_blank"
						:class="$style.learnMoreLink"
						>{{ i18n.baseText('settings.sso.settings.roleMappingMethod.idp.learnMore') }}</a
					>
				</N8nCallout>
			</div>
			<DefaultConditionRow
				v-model="defaultInstanceRole"
				standalone
				:label="i18n.baseText('settings.sso.settings.roleMappingRules.defaultCondition.idp')"
				:disabled="disabled || !canManage"
			/>
		</template>
	</div>
</template>
<style lang="scss" module="shared" src="../../styles/sso-form.module.scss" />
<style lang="scss" module>
.optionContent {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	padding: var(--spacing--4xs) 0;
	white-space: normal;
	line-height: var(--line-height--md);
}

.optionTitle {
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	color: var(--color--text--shade-1);
}

.optionDescription {
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
}

.callout {
	background-color: var(--color--background);
	border-color: var(--color--foreground);

	:global(.n8n-callout-icon svg) {
		color: var(--color--text--shade-1);
	}
}

.infoBox {
	padding: var(--spacing--xs) 0;
}

.learnMoreLink {
	display: block;
	margin-top: var(--spacing--4xs);
	color: var(--color--text--shade-1);
	font-weight: var(--font-weight--medium);
	font-size: var(--font-size--2xs);
	text-decoration: underline;

	&:hover {
		color: var(--color--primary);
	}
}
</style>
