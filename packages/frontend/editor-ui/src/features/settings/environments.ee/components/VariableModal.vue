<script lang="ts" setup>
import { VARIABLE_MODAL_KEY } from '../environments.constants';
import { computed, nextTick, reactive, ref, onMounted } from 'vue';
import { useUIStore } from '@/app/stores/ui.store';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nFormInput,
	N8nInputLabel,
	N8nButton,
	N8nCallout,
	N8nText,
	N8nIcon,
	N8nCombobox2,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	updatedIconSet,
	type ComboboxItem,
	type ComboboxSeparatorItem,
	type IconName,
	type IconOrEmoji,
} from '@n8n/design-system';
import type { Rule, RuleGroup } from '@/Interface';
import type { EnvironmentVariable, VariableModalOptions } from '../environments.types';
import { useEnvironmentsStore } from '../environments.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { getResourcePermissions } from '@n8n/permissions';
import { useI18n } from '@n8n/i18n';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<VariableModalOptions>(), {
	mode: 'new',
	variable: undefined,
	projectId: undefined,
});

const i18n = useI18n();
const { showError } = useToast();
const uiStore = useUIStore();
const environmentsStore = useEnvironmentsStore();
const projectsStore = useProjectsStore();
const usersStore = useUsersStore();
const sourceControlStore = useSourceControlStore();

const modalOpen = computed(() => uiStore.modalsById[VARIABLE_MODAL_KEY]?.open === true);
const loading = ref(false);
const keyInputRef = ref<InstanceType<typeof N8nFormInput> | null>(null);

const keyValidationRules: Array<Rule | RuleGroup> = [
	{ name: 'REQUIRED' },
	{ name: 'MAX_LENGTH', config: { maximum: 50 } },
	{
		name: 'MATCH_REGEX',
		config: {
			regex: /^[A-Za-z0-9_]+$/,
			message: i18n.baseText('variables.editing.key.error.regex'),
		},
	},
];

const VALUE_MAX_LENGTH = 1000;
const valueValidationRules: Array<Rule | RuleGroup> = [
	{ name: 'MAX_LENGTH', config: { maximum: VALUE_MAX_LENGTH } },
];

function getInitialProjectId() {
	if (props.destination?.kind === 'resolved') return props.destination.project.id;
	if (props.destination?.kind === 'pending') return props.destination.id;
	if (props.variable) return props.variable.project?.id;
	if (props.projectId !== undefined) return props.projectId;
	return projectsStore.currentProjectId;
}

const form = reactive<{
	key: string;
	value: string;
	projectId?: string | null;
}>({
	key: props.variable?.key ?? props.initialValues?.key ?? '',
	value: props.variable?.value ?? props.initialValues?.value ?? '',
	projectId: getInitialProjectId(),
});

const formValidation = reactive<{
	key: boolean;
	value: boolean;
}>({
	key: false,
	value: false,
});

const keyExistsInSameScope = computed(
	() =>
		!!form.key &&
		environmentsStore
			.getVariablesInScope(form.projectId)
			.some(
				(variable) =>
					variable.key === form.key &&
					(props.mode !== 'edit' || variable.id !== props.variable?.id),
			),
);

const globalVariableExistsWarning = computed(
	() =>
		!!form.projectId &&
		!keyExistsInSameScope.value &&
		environmentsStore.getVariablesInScope(null).some((variable) => variable.key === form.key),
);

const isValid = computed(
	() => Object.values(formValidation).every((value) => value) && !keyExistsInSameScope.value,
);

const modalTitle = computed(() =>
	props.mode === 'new'
		? i18n.baseText('variables.modal.title.create')
		: i18n.baseText('variables.modal.title.edit'),
);

type ScopeOption = {
	value: string;
	label: string;
	icon: IconOrEmoji;
	disabled: boolean;
};

const projectOptions = computed<ScopeOption[]>(() => {
	const readOnly = sourceControlStore.preferences.branchReadOnly;

	const options: ScopeOption[] = [
		{
			value: '',
			label: i18n.baseText('variables.modal.scope.global'),
			icon: { type: 'icon', value: 'database' },
			disabled:
				readOnly || !getResourcePermissions(usersStore.currentUser?.globalScopes).variable?.create,
		},
	];

	if (projectsStore.personalProject) {
		options.push({
			value: projectsStore.personalProject.id,
			label: i18n.baseText('projects.menu.personal'),
			icon: { type: 'icon', value: 'user' },
			disabled:
				readOnly ||
				!getResourcePermissions(projectsStore.personalProject.scopes).projectVariable?.create,
		});
	}

	options.push(
		...projectsStore.myProjects
			.filter((project) => project.type === 'team')
			.map((project) => {
				const icon = (project.icon || {
					type: 'icon' as const,
					value: 'layer-group',
				}) as IconOrEmoji;
				return {
					value: project.id,
					label: project.name ?? project.id,
					icon,
					disabled: readOnly || !getResourcePermissions(project.scopes).projectVariable?.create,
				};
			}),
	);

	return options;
});

/** The new select rejects an empty string. This value means the global scope. */
const GLOBAL_SCOPE = 'global';

function isIconName(value: string): value is IconName {
	return value in updatedIconSet;
}

/** The closed field draws the leading slot only when the item has an icon. */
function closedFieldIcon(icon: IconOrEmoji): IconName {
	if (icon.type === 'icon' && isIconName(icon.value)) return icon.value;
	// An emoji has no icon name. Any real name keeps the leading slot.
	return 'layers';
}

const scopeItems = computed((): ComboboxItem[] => {
	const [global, ...projects] = projectOptions.value.map((option) => ({
		value: option.value || GLOBAL_SCOPE,
		label: option.label,
		disabled: option.disabled,
		icon: closedFieldIcon(option.icon),
	}));
	if (!global || projects.length === 0) return global ? [global] : [];
	const separator: ComboboxSeparatorItem = { type: 'separator' };
	return [global, separator, ...projects];
});

const scopeValue = computed(() => form.projectId || GLOBAL_SCOPE);

function scopeIcon(value: string): IconOrEmoji {
	const projectId = value === GLOBAL_SCOPE ? '' : value;
	return (
		projectOptions.value.find((option) => option.value === projectId)?.icon ?? {
			type: 'icon',
			value: 'database',
		}
	);
}

function onScopeSelect(value: string | string[] | undefined) {
	if (typeof value !== 'string') return;
	form.projectId = value === GLOBAL_SCOPE ? '' : value;
}

const showScopeField = computed(() => {
	// Hidden when the caller already chose a scope (projectId prop) or we're in a project
	return (
		!props.destination &&
		props.mode === 'new' &&
		props.projectId === undefined &&
		!projectsStore.currentProjectId
	);
});

const destinationName = computed(() =>
	props.destination?.kind === 'resolved' ? props.destination.project.name : props.destination?.name,
);

// On a protected instance, source control owns which variables exist and their keys.
// Users can still edit values, because source control does not carry them.
// Bindings can still be created during the promotion apply flow.
const isProtectedInstance = computed(() => sourceControlStore.preferences.branchReadOnly);
const isKeyLocked = computed(() => props.mode === 'edit' && isProtectedInstance.value);

const canCreate = computed(() => {
	if (props.mode === 'new' && isProtectedInstance.value && !props.allowOnProtectedInstance)
		return false;
	if (!props.onCreate) return true;
	const destination = props.destination;
	if (!destination)
		return !!getResourcePermissions(usersStore.currentUser?.globalScopes).variable.create;
	const project =
		destination.kind === 'resolved'
			? destination.project
			: projectsStore.myProjects.find((item) => item.id === destination.id);
	if (project) return !!getResourcePermissions(project.scopes).projectVariable.create;
	return destination.kind === 'pending' && destination.permissions.create;
});

async function closeDialog() {
	if (loading.value) return;
	uiStore.closeModal(VARIABLE_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

async function handleSubmit() {
	if (loading.value || !isValid.value || !canCreate.value) {
		return;
	}

	try {
		loading.value = true;

		const variablePayload: Omit<EnvironmentVariable, 'id' | 'project'> & {
			projectId?: string | null;
		} = {
			key: form.key,
			value: form.value,
		};

		if (typeof form.projectId !== 'undefined') {
			variablePayload.projectId = form.projectId;
		}

		if (props.mode === 'new') {
			await (props.onCreate ?? environmentsStore.createVariable)(variablePayload);
		} else if (props.variable) {
			await environmentsStore.updateVariable({
				id: props.variable.id,
				...variablePayload,
			});
		}

		uiStore.closeModal(VARIABLE_MODAL_KEY);
	} catch (error) {
		showError(error, i18n.baseText('variables.errors.save'));
	} finally {
		loading.value = false;
	}
}

onMounted(async () => {
	void projectsStore.getMyProjects();
	await nextTick();
	const input = keyInputRef.value?.inputRef;
	if (input) {
		requestAnimationFrame(() => {
			input.focus();
		});
	}
	if (props.mode === 'new') {
		// This validation rule is not added for "edit" mode
		// since we added this rule a while after variables were released
		// and we want to add the "don't start with number" validation in a backwards-compatible manner.
		keyValidationRules.push({
			name: 'MATCH_REGEX',
			config: {
				regex: /^[A-Za-z_]/,
				message: i18n.baseText('variables.editing.key.error.regex-no-start-with-number'),
			},
		});
	}
});
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="xlarge"
		:header="modalTitle"
		:show-close-button="!loading"
		:stacked="appendToBody === true"
		:data-test-id="`${VARIABLE_MODAL_KEY}-modal`"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody>
			<div :class="$style.form" @keyup.enter="handleSubmit">
				<N8nCallout v-if="notice" theme="info">{{ notice() }}</N8nCallout>
				<N8nText v-if="destinationName">{{ destinationName }}</N8nText>
				<N8nFormInput
					ref="keyInputRef"
					v-model="form.key"
					:disabled="fixedKey || isKeyLocked || loading"
					:label="i18n.baseText('variables.modal.key.label')"
					name="key"
					focus-initially
					data-test-id="variable-modal-key-input"
					:placeholder="i18n.baseText('variables.editing.key.placeholder')"
					required
					:validate-on-blur="true"
					:validation-rules="keyValidationRules"
					@validate="(value: boolean) => (formValidation.key = value)"
				/>

				<N8nCallout
					v-if="keyExistsInSameScope"
					theme="danger"
					data-test-id="variable-modal-key-exists-error"
				>
					{{ i18n.baseText('variables.modal.error.keyExistsInProject') }}
				</N8nCallout>

				<N8nCallout
					v-else-if="globalVariableExistsWarning"
					theme="warning"
					data-test-id="variable-modal-global-exists-warning"
				>
					{{ i18n.baseText('variables.modal.warning.globalKeyExists') }}
				</N8nCallout>

				<N8nFormInput
					v-model="form.value"
					:disabled="loading"
					name="value"
					:label="i18n.baseText('variables.modal.value.label')"
					data-test-id="variable-modal-value-input"
					:placeholder="i18n.baseText('variables.editing.value.placeholder')"
					type="textarea"
					:autosize="{ minRows: 3, maxRows: 6 }"
					:maxlength="VALUE_MAX_LENGTH"
					:validate-on-blur="true"
					:validation-rules="valueValidationRules"
					@validate="(value: boolean) => (formValidation.value = value)"
				/>

				<div v-if="showScopeField">
					<N8nInputLabel :label="i18n.baseText('variables.modal.scope.label')" color="text-dark">
						<N8nCombobox2
							:model-value="scopeValue"
							:items="scopeItems"
							size="large"
							data-test-id="variable-modal-scope-select"
							@update:model-value="onScopeSelect"
						>
							<template #item-leading="{ item, ui }">
								<span
									v-if="scopeIcon(item.value).type === 'emoji'"
									:class="[ui.class, $style.menuItemEmoji]"
								>
									{{ scopeIcon(item.value).value }}
								</span>
								<N8nIcon v-else :icon="scopeIcon(item.value).value" size="large" v-bind="ui" />
							</template>
						</N8nCombobox2>
					</N8nInputLabel>
				</div>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<div :class="$style.footer">
				<N8nButton
					variant="outline"
					:label="i18n.baseText('variables.modal.button.cancel')"
					data-test-id="variable-modal-cancel-button"
					:disabled="loading"
					@click="closeDialog"
				/>
				<N8nButton
					:loading="loading"
					:disabled="!isValid || !canCreate || loading"
					:label="i18n.baseText('variables.modal.button.save')"
					data-test-id="variable-modal-save-button"
					@click="handleSubmit"
				/>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.footer {
	display: flex;
	flex-direction: row;
	justify-content: flex-end;
	align-items: center;
	gap: var(--spacing--xs);
}

.menuItemEmoji {
	font-size: var(--font-size--sm);
	/* The trigger sets line-height: 0. The emoji needs its own line box. */
	line-height: 1;
}
</style>
