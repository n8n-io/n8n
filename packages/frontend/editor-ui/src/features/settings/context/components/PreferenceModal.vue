<script lang="ts" setup>
import type { AiPreferenceScope } from '@n8n/api-types';
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nCombobox2,
	N8nFormInput,
	N8nIcon,
	N8nInputLabel,
	N8nText,
	updatedIconSet,
	type IconName,
	type IconOrEmoji,
} from '@n8n/design-system';
import { useUsersStore } from '@n8n/stores/users.store';
import type { Rule, RuleGroup } from '@/Interface';

import type { PreferenceExample } from '@/experiments/preferencesEmptyState/preferenceExamples';
import { DEFAULT_PROJECT_ICON } from '@/features/collaboration/projects/projects.constants';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

import { PREFERENCE_TEXT_MAX_LENGTH } from '../context.constants';
import { useContextStore } from '../context.store';
import type { Preference } from '../context.types';
import {
	canWriteInstanceScope,
	canWriteProjectScope,
	preferenceAudience,
	preferenceScope,
	preferenceUserName,
	preferenceWriteRejectionReason,
	toPreferencePermissions,
} from '../context.utils';

/** Owned by the preferences page: `open`, the row to edit or null, and `saved` to reload. */
const props = defineProps<{
	open: boolean;
	preference: Preference | null;
	example?: PreferenceExample;
}>();

const emit = defineEmits<{
	'update:open': [open: boolean];
	saved: [];
}>();

const mode = computed(() => (props.preference ? 'edit' : 'new'));
const preference = computed(() => props.preference);

const i18n = useI18n();
const telemetry = useTelemetry();
const { showError } = useToast();
const projectsStore = useProjectsStore();
const usersStore = useUsersStore();
const contextStore = useContextStore();

const loading = ref(false);

/** A save reports back only while its opening is current, so it never closes a newer dialog. */
let openToken = 0;

const USER_SCOPE_VALUE = 'user';
const INSTANCE_SCOPE_VALUE = 'instance';
const USER_SCOPE_PREFIX = 'user:';
const PROJECT_SCOPE_PREFIX = 'project:';
const projectScopeValue = (id: string) => `${PROJECT_SCOPE_PREFIX}${id}`;
const userScopeValue = (id: string) => `${USER_SCOPE_PREFIX}${id}`;

const USER_ICON: IconOrEmoji = { type: 'icon', value: 'user' };
const INSTANCE_ICON: IconOrEmoji = { type: 'icon', value: 'globe' };

const currentUserId = computed(() => usersStore.currentUser?.id);

function initialScopeValue() {
	const editing = preference.value;
	if (!editing) return USER_SCOPE_VALUE;

	const scope = preferenceScope(editing);
	if (scope === 'instance') return INSTANCE_SCOPE_VALUE;
	if (scope === 'project' && editing.projectId) return projectScopeValue(editing.projectId);
	// Another user's row keeps its owner. A bare `user` scope would hand it to the caller.
	if (editing.userId && editing.userId !== currentUserId.value) {
		return userScopeValue(editing.userId);
	}
	return USER_SCOPE_VALUE;
}

const initialScope = ref(initialScopeValue());

const expectedUpdatedAt = ref(preference.value?.updatedAt);

const form = reactive({
	content: preference.value?.content ?? '',
	scope: initialScope.value,
});

function resetForm() {
	expectedUpdatedAt.value = preference.value?.updatedAt;
	initialScope.value = initialScopeValue();
	form.content = preference.value?.content ?? props.example?.content ?? '';
	form.scope = initialScope.value;
	contentValid.value = false;
}

const contentValid = ref(false);

const contentValidationRules: Array<Rule | RuleGroup> = [
	{ name: 'REQUIRED' },
	{ name: 'MAX_LENGTH', config: { maximum: PREFERENCE_TEXT_MAX_LENGTH } },
];

// Trimmed: the prompt renderer drops blank preferences.
const trimmedContent = computed(() => form.content.trim());

type ScopeOption = { value: string; label: string; icon: IconOrEmoji; usable: boolean };

/** The current target when the caller's own list lacks it, such as another user's row. */
function currentTargetOption(editing: Preference): ScopeOption {
	const audience = preferenceAudience(editing, currentUserId.value);
	if (audience.kind === 'user') {
		return {
			value: initialScope.value,
			label: i18n.baseText('settings.context.preferences.scope.otherUser', {
				interpolate: { name: preferenceUserName(audience.user) },
			}),
			icon: USER_ICON,
			usable: true,
		};
	}
	if (audience.kind === 'personalProject') {
		return {
			value: initialScope.value,
			label: i18n.baseText('settings.context.preferences.scope.otherPersonalProject', {
				interpolate: { name: audience.ownerName },
			}),
			icon: USER_ICON,
			usable: true,
		};
	}
	return {
		value: initialScope.value,
		label: editing.project?.name ?? editing.projectId ?? '',
		icon: editing.project?.icon ?? DEFAULT_PROJECT_ICON,
		usable: true,
	};
}

const scopeOptions = computed<ScopeOption[]>(() => {
	const options: ScopeOption[] = [
		{
			value: USER_SCOPE_VALUE,
			label: i18n.baseText('settings.context.preferences.scope.user'),
			icon: USER_ICON,
			usable: true,
		},
	];

	const personal = projectsStore.myProjects.find((project) => project.type === 'personal');
	if (personal) {
		options.push({
			value: projectScopeValue(personal.id),
			label: i18n.baseText('settings.context.preferences.scope.personalProject'),
			icon: USER_ICON,
			usable: canWriteProjectScope(personal.id),
		});
	}

	options.push({
		value: INSTANCE_SCOPE_VALUE,
		label: i18n.baseText('settings.context.preferences.scope.instance'),
		icon: INSTANCE_ICON,
		usable: canWriteInstanceScope(),
	});

	options.push(
		...projectsStore.myProjects
			.filter((project) => project.type === 'team')
			.map((project) => ({
				value: projectScopeValue(project.id),
				label: project.name ?? project.id,
				icon: project.icon ?? DEFAULT_PROJECT_ICON,
				usable: canWriteProjectScope(project.id),
			})),
	);

	const editing = preference.value;
	if (editing && !options.some((option) => option.value === initialScope.value)) {
		options.unshift(currentTargetOption(editing));
	}

	// Unusable targets are left out. A move needs the delete right on the row and the
	// create right at the target. The current target always stays.
	const canLeave = !editing || toPreferencePermissions(editing).delete;
	return options.filter(
		(option) => option.value === initialScope.value || (canLeave && option.usable),
	);
});

function isIconName(value: string): value is IconName {
	return value in updatedIconSet;
}

/** The closed field draws the leading slot only when the item has an icon. */
function closedFieldIcon(icon: IconOrEmoji): IconName {
	if (icon.type === 'icon' && isIconName(icon.value)) return icon.value;
	// An emoji has no icon name. Any real name keeps the leading slot.
	return 'layers';
}

const scopeItems = computed(() =>
	scopeOptions.value.map((option) => ({
		value: option.value,
		label: option.label,
		icon: closedFieldIcon(option.icon),
	})),
);

function scopeIcon(value: string | undefined) {
	return scopeOptions.value.find((option) => option.value === value)?.icon;
}

function onScopeSelect(value: string | string[] | undefined) {
	if (typeof value === 'string') form.scope = value;
}

const modalTitle = computed(() =>
	mode.value === 'new'
		? i18n.baseText('settings.context.preferences.modal.title.create')
		: i18n.baseText('settings.context.preferences.modal.title.edit'),
);

const isValid = computed(() => contentValid.value && trimmedContent.value.length > 0);

function parseScope(): {
	scope: AiPreferenceScope;
	projectId: string | null;
	userId: string | null;
} {
	if (form.scope === USER_SCOPE_VALUE) {
		// A create targets the caller by default. An edit must name its owner, or the
		// server refuses it, so the caller's own id travels on an edit.
		return {
			scope: 'user',
			projectId: null,
			userId: mode.value === 'edit' ? (currentUserId.value ?? null) : null,
		};
	}
	if (form.scope === INSTANCE_SCOPE_VALUE) {
		return { scope: 'instance', projectId: null, userId: null };
	}
	if (form.scope.startsWith(USER_SCOPE_PREFIX)) {
		return { scope: 'user', projectId: null, userId: form.scope.slice(USER_SCOPE_PREFIX.length) };
	}
	return {
		scope: 'project',
		projectId: form.scope.slice(PROJECT_SCOPE_PREFIX.length),
		userId: null,
	};
}

function closeModal() {
	emit('update:open', false);
}

async function handleSubmit() {
	if (!isValid.value || loading.value) return;
	const token = openToken;

	const { scope, projectId, userId } = parseScope();
	const content = trimmedContent.value;
	// The owner travels on every user-scope edit, and on a create only when it is not the caller.
	const payload = { content, scope, projectId, ...(userId ? { userId } : {}) };

	try {
		loading.value = true;
		if (mode.value === 'new') {
			await contextStore.createPreference(payload);
			telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_CREATED_PREFERENCE, {
				scope_type: scope,
				text_length: content.length,
				...(projectId ? { project_id: projectId } : {}),
				...(props.example ? { example_id: props.example.id } : {}),
			});
		} else if (preference.value) {
			await contextStore.updatePreference(preference.value.id, {
				...payload,
				expectedUpdatedAt: expectedUpdatedAt.value,
			});
			telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_UPDATED_PREFERENCE, {
				scope_type: scope,
				text_length: content.length,
				scope_changed: form.scope !== initialScope.value,
				...(projectId ? { project_id: projectId } : {}),
				surface: 'ui',
			});
		}
		if (token === openToken) emit('saved');
	} catch (error) {
		// A refused save from the settings page reports the same reasons an assistant write does,
		// so the cap, the duplicate check and a missing right are visible on every surface.
		telemetry.track(TELEMETRY_EVENT.CONTEXT.PREFERENCE_WRITE_REJECTED, {
			surface: 'ui',
			reason: preferenceWriteRejectionReason(error),
			scope_type: scope,
			text_length: content.length,
		});
		showError(error, i18n.baseText('settings.context.preferences.error.save'));
	} finally {
		loading.value = false;
	}
}

watch(
	() => props.open,
	(open) => {
		if (!open) return;
		openToken += 1;
		resetForm();
		// The open, not the save: an open with no save that follows is an abandoned edit.
		telemetry.track(TELEMETRY_EVENT.CONTEXT.USER_OPENED_PREFERENCE_MODAL, {
			mode: mode.value,
			...(preference.value ? { scope_type: preferenceScope(preference.value) } : {}),
			...(props.example ? { example_id: props.example.id } : {}),
		});
		void projectsStore.getMyProjects();
	},
	{ immediate: true },
);
</script>

<template>
	<N8nDialog
		:open="open"
		:header="modalTitle"
		:description="
			example
				? i18n.baseText('experiments.preferencesEmptyState.examples.modalDescription')
				: undefined
		"
		size="xlarge"
		:disable-outside-pointer-events="true"
		data-test-id="preference-modal"
		@update:open="emit('update:open', $event)"
	>
		<N8nDialogBody :class="$style.form">
			<N8nFormInput
				v-model="form.content"
				name="content"
				type="textarea"
				focus-initially
				required
				:label="i18n.baseText('settings.context.preferences.modal.text.label')"
				:placeholder="i18n.baseText('settings.context.preferences.modal.text.placeholder')"
				:autosize="{ minRows: 6, maxRows: 16 }"
				:maxlength="PREFERENCE_TEXT_MAX_LENGTH"
				:validate-on-blur="false"
				:validation-rules="contentValidationRules"
				data-test-id="preference-modal-text-input"
				@validate="(value: boolean) => (contentValid = value)"
			/>
			<N8nText
				:class="$style.counter"
				size="small"
				color="text-light"
				data-test-id="preference-modal-counter"
			>
				{{ form.content.length }} / {{ PREFERENCE_TEXT_MAX_LENGTH }}
			</N8nText>

			<N8nInputLabel
				:label="i18n.baseText('settings.context.preferences.modal.scope.label')"
				color="text-dark"
			>
				<N8nCombobox2
					:model-value="form.scope"
					:items="scopeItems"
					size="large"
					:teleported="false"
					data-test-id="preference-modal-scope-select"
					@update:model-value="onScopeSelect"
				>
					<template #item-leading="{ item, ui }">
						<N8nText
							v-if="scopeIcon(item.value)?.type === 'emoji'"
							:class="[$style.emoji, ui.class]"
						>
							{{ scopeIcon(item.value)?.value }}
						</N8nText>
						<N8nIcon
							v-else-if="scopeIcon(item.value)?.type === 'icon'"
							:class="ui.class"
							:icon="scopeIcon(item.value)!.value"
						/>
					</template>
				</N8nCombobox2>
			</N8nInputLabel>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:label="i18n.baseText('settings.context.preferences.modal.cancel')"
				data-test-id="preference-modal-cancel-button"
				@click="closeModal"
			/>
			<N8nButton
				:loading="loading"
				:disabled="!isValid"
				:label="i18n.baseText('settings.context.preferences.modal.save')"
				data-test-id="preference-modal-save-button"
				@click="handleSubmit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.counter {
	align-self: flex-end;
	margin-top: calc(-1 * var(--spacing--xs));
}

.emoji {
	line-height: 1;
}
</style>
