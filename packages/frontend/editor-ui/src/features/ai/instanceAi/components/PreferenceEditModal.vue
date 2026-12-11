<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AiPreferenceScope } from '@n8n/api-types';
import { AI_PREFERENCE_CONTENT_MAX_LENGTH, aiPreferenceContentSchema } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nFormInput,
	N8nIcon,
	N8nInputLabel,
	N8nSelect2,
	N8nText,
	type IconOrEmoji,
	type SelectValue,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import type { Rule, RuleGroup } from '@/Interface';

import { DEFAULT_PROJECT_ICON } from '@/features/collaboration/projects/projects.constants';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useContextStore } from '@/features/settings/context/context.store';
import {
	canWriteInstanceScope,
	canWriteProjectScope,
} from '@/features/settings/context/context.utils';

import { usePreferenceCardHost } from '../preferenceCardHost';
import { preferenceScopeLabel } from '../preferenceScope.utils';

type FailureKey =
	| 'instanceAi.preferenceCard.modal.saveFailed'
	| 'instanceAi.preferenceCard.modal.removeFailed';

const open = defineModel<boolean>('open', { required: true });

const props = defineProps<{
	preferenceId: string;
	/** The text the row currently holds. Save stays off until the draft differs from it. */
	content: string;
	/** Where the row is now. The select opens on it and always lists it. */
	scope: AiPreferenceScope;
	projectId: string | null;
	/** The owner of a user-scoped row. An edit must name it, so it travels with the request. */
	userId: string | null;
	runId: string;
	toolCallId: string;
}>();

const i18n = useI18n();
const host = usePreferenceCardHost();

const projectsStore = useProjectsStore();
const usersStore = useUsersStore();
const contextStore = useContextStore();

/** Select values, in the shape the settings modal uses: `user`, `instance`, `project:<id>`. */
const USER_SCOPE_VALUE = 'user';
const INSTANCE_SCOPE_VALUE = 'instance';
const PROJECT_SCOPE_PREFIX = 'project:';
const projectScopeValue = (id: string) => `${PROJECT_SCOPE_PREFIX}${id}`;

function scopeValueOf(scope: AiPreferenceScope, projectId: string | null): string {
	if (scope === 'instance') return INSTANCE_SCOPE_VALUE;
	if (scope === 'project' && projectId) return projectScopeValue(projectId);
	return USER_SCOPE_VALUE;
}

const currentScopeValue = computed(() => scopeValueOf(props.scope, props.projectId));
const scopeDraft = ref(currentScopeValue.value);
/** Whether this opening has moved the select. Only then may an edit carry a scope. */
const scopeTouched = ref(false);

/**
 * The row behind the card may resolve while this modal is open, which moves
 * `currentScopeValue` under the draft. A draft nobody has moved follows it, so an
 * untouched select cannot save the scope the card guessed before the row arrived.
 */
watch(currentScopeValue, (value) => {
	if (!scopeTouched.value) scopeDraft.value = value;
});

type ScopeOption = { value: string; label: string; icon: IconOrEmoji };

// The same icons as the settings modal: the user for "Just you", a globe for everyone.
const USER_ICON: IconOrEmoji = { type: 'icon', value: 'user' };
const INSTANCE_ICON: IconOrEmoji = { type: 'icon', value: 'globe' };

function optionFor(value: string): ScopeOption {
	const projects = projectsStore.myProjects;
	if (value === USER_SCOPE_VALUE) {
		return { value, label: preferenceScopeLabel(i18n, 'user', null, projects), icon: USER_ICON };
	}
	if (value === INSTANCE_SCOPE_VALUE) {
		return {
			value,
			label: preferenceScopeLabel(i18n, 'instance', null, projects),
			icon: INSTANCE_ICON,
		};
	}
	const projectId = value.slice(PROJECT_SCOPE_PREFIX.length);
	const project = projects.find((candidate) => candidate.id === projectId);
	return {
		value,
		label: preferenceScopeLabel(i18n, 'project', projectId, projects, host.projectId()),
		icon: project?.type === 'personal' ? USER_ICON : (project?.icon ?? DEFAULT_PROJECT_ICON),
	};
}

/**
 * The scopes this user may write, from the same helpers the settings modal uses: the
 * user always, the thread's project when they hold `projectAiPreference:create` on it,
 * the instance when they hold the global `aiPreference:create`. The row's current scope
 * is always listed, so the select shows where the row is even when the user could not
 * put it there today. The server refuses a move the user may not make.
 */
const scopeOptions = computed<ScopeOption[]>(() => {
	const values = [USER_SCOPE_VALUE];
	const boundProjectId = host.projectId();
	if (boundProjectId && canWriteProjectScope(boundProjectId)) {
		values.push(projectScopeValue(boundProjectId));
	}
	if (canWriteInstanceScope()) values.push(INSTANCE_SCOPE_VALUE);
	if (!values.includes(currentScopeValue.value)) values.push(currentScopeValue.value);
	return values.map(optionFor);
});

const scopeItems = computed(() =>
	scopeOptions.value.map((option) => ({
		value: option.value,
		label: option.label,
	})),
);

function scopeIcon(value: string): IconOrEmoji {
	return scopeOptions.value.find((option) => option.value === value)?.icon ?? DEFAULT_PROJECT_ICON;
}

function onScopeSelect(value: SelectValue | undefined) {
	if (typeof value !== 'string') return;
	if (!scopeOptions.value.some((option) => option.value === value)) return;
	scopeDraft.value = value;
	scopeTouched.value = true;
}

function parseScope(): {
	scope: AiPreferenceScope;
	projectId: string | null;
	userId: string | null;
} {
	const value = scopeDraft.value;
	if (value === INSTANCE_SCOPE_VALUE) return { scope: 'instance', projectId: null, userId: null };
	if (value.startsWith(PROJECT_SCOPE_PREFIX)) {
		return { scope: 'project', projectId: value.slice(PROJECT_SCOPE_PREFIX.length), userId: null };
	}
	// An edit must name its owner, and the server refuses a user-scope edit that does not.
	// A row that is already user-scoped keeps the owner the result gave, so a missing one is
	// refused instead of being read as a move to the caller. A move into user scope from
	// another scope has no prior owner, so it names the caller.
	const owner = props.scope === 'user' ? props.userId : usersStore.currentUser?.id;
	return { scope: 'user', projectId: null, userId: owner ?? null };
}

const initialContent = ref(props.content);
const draft = ref(props.content);
const expectedUpdatedAt = ref<string>();
const busy = ref(false);
const errorMessage = ref('');

// Each opening starts from what is stored, so a cancelled edit leaves nothing behind.
watch(open, async (isOpen, _wasOpen, onCleanup) => {
	if (!isOpen) return;
	draft.value = props.content;
	scopeDraft.value = currentScopeValue.value;
	scopeTouched.value = false;
	errorMessage.value = '';
	expectedUpdatedAt.value = undefined;
	void projectsStore.getMyProjects();
	let current = true;
	onCleanup(() => {
		current = false;
	});
	if (!contextStore.rowById.has(props.preferenceId)) {
		await contextStore.resolveRows([props.preferenceId]);
	}
	if (!current) return;
	const row = contextStore.rowById.get(props.preferenceId);
	if (!row) {
		errorMessage.value = i18n.baseText('instanceAi.preferenceCard.modal.saveFailed');
		return;
	}
	initialContent.value = row.content;
	draft.value = row.content;
	expectedUpdatedAt.value = row.updatedAt;
});

// The same rules, counter, and cap as the preference modal on the settings page.
const contentValidationRules: Array<Rule | RuleGroup> = [
	{ name: 'REQUIRED' },
	{ name: 'MAX_LENGTH', config: { maximum: AI_PREFERENCE_CONTENT_MAX_LENGTH } },
];

const validation = computed(() => aiPreferenceContentSchema.safeParse(draft.value));

const scopeChanged = computed(() => scopeDraft.value !== currentScopeValue.value);

// Nothing to accept when neither the text nor the scope changed: the preference is already saved.
const isDirty = computed(() => draft.value.trim() !== initialContent.value || scopeChanged.value);
const canSave = computed(
	() =>
		isDirty.value &&
		validation.value.success &&
		expectedUpdatedAt.value !== undefined &&
		!busy.value,
);

async function save() {
	if (!canSave.value || !validation.value.success) return;
	busy.value = true;
	errorMessage.value = '';
	try {
		const preference = await host.edit(cardTarget(), {
			content: validation.value.data,
			expectedUpdatedAt: expectedUpdatedAt.value,
			// The scope travels only when the user moved it. The card's idea of where the row
			// lives is its own last write, which a move on the settings page or over MCP makes
			// stale, so restating it on a text-only edit would undo that move.
			...(scopeChanged.value ? parseScope() : {}),
		});
		// An answer without the card state leaves the row state unknown, so the modal stays open.
		if (!preference) {
			errorMessage.value = i18n.baseText('instanceAi.preferenceCard.modal.saveFailed');
			return;
		}
		// The row the write returned, so the card reads the new scope without another read.
		contextStore.setRow(preference);
		open.value = false;
	} catch (error) {
		// The refusal belongs next to the text that caused it, so the modal stays open.
		errorMessage.value = messageOf(error, 'instanceAi.preferenceCard.modal.saveFailed');
	} finally {
		busy.value = false;
	}
}

async function remove() {
	if (busy.value) return;
	busy.value = true;
	errorMessage.value = '';
	try {
		// Opening this modal is the deliberate step, so nothing asks again here.
		if (!(await host.undo(cardTarget()))) {
			errorMessage.value = i18n.baseText('instanceAi.preferenceCard.modal.removeFailed');
			return;
		}
		// The row is gone, so nothing may resolve it again.
		contextStore.forgetRow(props.preferenceId);
		open.value = false;
	} catch (error) {
		errorMessage.value = messageOf(error, 'instanceAi.preferenceCard.modal.removeFailed');
	} finally {
		busy.value = false;
	}
}

function cardTarget() {
	return {
		preferenceId: props.preferenceId,
		toolCallId: props.toolCallId,
		runId: props.runId,
	};
}

/** A close while a request is in flight would hide the refusal it may still return. */
function onOpenChange(value: boolean) {
	if (busy.value) return;
	open.value = value;
}

/** The server explains a refusal better than a generic line, so prefer its message. */
function messageOf(error: unknown, fallbackKey: FailureKey): string {
	if (error instanceof Error && error.message) return error.message;
	return i18n.baseText(fallbackKey);
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="xlarge"
		:header="i18n.baseText('instanceAi.preferenceCard.modal.title')"
		data-test-id="instance-ai-preference-modal"
		@update:open="onOpenChange"
	>
		<N8nDialogBody>
			<N8nDialogDescription>
				{{ i18n.baseText('instanceAi.preferenceCard.modal.subtitle') }}
			</N8nDialogDescription>
			<div :class="$style.form">
				<N8nFormInput
					v-model="draft"
					name="content"
					type="textarea"
					required
					:label="i18n.baseText('instanceAi.preferenceCard.modal.textLabel')"
					:autosize="{ minRows: 6, maxRows: 16 }"
					:maxlength="AI_PREFERENCE_CONTENT_MAX_LENGTH"
					:validate-on-blur="false"
					:validation-rules="contentValidationRules"
					:disabled="busy || expectedUpdatedAt === undefined"
					data-test-id="instance-ai-preference-modal-text"
				/>
				<N8nText
					:class="$style.counter"
					size="small"
					color="text-light"
					data-test-id="instance-ai-preference-modal-counter"
				>
					{{ draft.length }} / {{ AI_PREFERENCE_CONTENT_MAX_LENGTH }}
				</N8nText>

				<N8nInputLabel
					:label="i18n.baseText('instanceAi.preferenceCard.modal.scopeLabel')"
					color="text-dark"
				>
					<N8nSelect2
						:model-value="scopeDraft"
						:items="scopeItems"
						size="large"
						:disabled="busy"
						data-test-id="instance-ai-preference-modal-scope"
						@update:model-value="onScopeSelect"
					>
						<template #item-leading="{ item, ui }">
							<span :class="ui.class">
								<N8nText
									v-if="scopeIcon(String(item.value)).type === 'emoji'"
									:class="$style.emoji"
								>
									{{ scopeIcon(String(item.value)).value }}
								</N8nText>
								<N8nIcon v-else :icon="scopeIcon(String(item.value)).value" />
							</span>
						</template>
					</N8nSelect2>
				</N8nInputLabel>

				<N8nCallout
					v-if="errorMessage"
					theme="danger"
					data-test-id="instance-ai-preference-modal-error"
				>
					{{ errorMessage }}
				</N8nCallout>
			</div>
		</N8nDialogBody>

		<N8nDialogFooter>
			<N8nButton
				:class="$style.remove"
				variant="destructive"
				:disabled="busy"
				data-test-id="instance-ai-preference-modal-remove"
				@click="remove"
			>
				{{ i18n.baseText('instanceAi.preferenceCard.modal.remove') }}
			</N8nButton>
			<N8nButton variant="outline" :disabled="busy" @click="open = false">
				{{ i18n.baseText('instanceAi.preferenceCard.modal.cancel') }}
			</N8nButton>
			<N8nButton
				:disabled="!canSave"
				:loading="busy"
				data-test-id="instance-ai-preference-modal-save"
				@click="save"
			>
				{{ i18n.baseText('instanceAi.preferenceCard.modal.save') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm) 0;
	border-bottom: var(--border-width) dashed var(--color--foreground);
	margin-bottom: var(--spacing--sm);
}

.counter {
	align-self: flex-end;
	margin-top: calc(-1 * var(--spacing--xs));
}

.emoji {
	line-height: 1;
}

/* Removal sits apart from Cancel and Save. */
.remove {
	margin-right: auto;
}
</style>
