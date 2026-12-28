<script setup lang="ts">
/**
 * How Improve works, as the "Improve" panel of the agent Settings tab. It uses the setting rows of
 * the other Settings panels: a label and a hint on the left, the control on the right. A change
 * applies at once.
 *
 * The backend does not keep these settings yet, and nothing runs on them. They stay in this
 * browser, for each user, project and agent, with the defaults from `utils/improveFixtures.ts`. A
 * quiet line says so. The design demo (`demo`) shows the fixture copy instead, with the reviewer
 * from the project rules. A change in the demo stays on the page and is never stored.
 */
import {
	N8nSelect2,
	N8nTagsInput2 as N8nTagsInput,
	N8nText,
	type TagsInputValue,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useLocalStorage } from '@vueuse/core';
import { computed, ref, useId, watch } from 'vue';

import { useUsersStore } from '@n8n/stores/users.store';
import AgentPanel from '@/features/agents/components/AgentPanel.vue';
import {
	FIXTURE_PROJECT_REVIEWER,
	FIXTURE_SETTINGS,
	type ImproveMode,
	type ImproveSettings,
	type ImproveTry,
	type ImproveWhen,
} from '@/features/agents/utils/improveFixtures';
import shared from '@/features/agents/styles/agent-panel.module.scss';

const props = defineProps<{
	projectId: string;
	agentId: string;
	disabled?: boolean;
	/** The Improve design demo is on: show the fixture copy. */
	demo?: boolean;
}>();

const i18n = useI18n();
const emailsLabelId = useId();

const usersStore = useUsersStore();

// One entry for each user, project and agent, so the recipients and the mode of one agent do not
// apply to another.
const storageKey = computed(
	() =>
		`N8N_AGENT_IMPROVE_SETTINGS:${usersStore.currentUserId ?? ''}:${props.projectId}:${props.agentId}`,
);

const storedSettings = useLocalStorage<ImproveSettings>(
	storageKey,
	{ ...FIXTURE_SETTINGS, emails: [] },
	{ mergeDefaults: true },
);
/** The settings of the design demo. They stay on this page and are never stored. */
const demoSettings = ref<ImproveSettings>({ ...FIXTURE_SETTINGS, emails: [] });
/** What the controls show and change: the demo settings in the demo, else the stored ones. */
const settings = computed(() => (props.demo ? demoSettings.value : storedSettings.value));
// A new demo, as after back and forward, starts from the fixture settings again. So does another
// user, project or agent: the panel can stay mounted while they change.
watch(
	[() => props.demo, () => props.projectId, () => props.agentId, () => usersStore.currentUserId],
	() => {
		demoSettings.value = { ...FIXTURE_SETTINGS, emails: [] };
	},
);

const MODES: ImproveMode[] = ['off', 'suggest', 'apply'];
const TRY: ImproveTry[] = ['both', 'newer', 'cheaper'];
const WHEN: ImproveWhen[] = ['newModel', 'weekly'];

const items = <T extends string>(values: T[], prefix: string) =>
	values.map((value) => ({ value, label: i18n.baseText(`${prefix}.${value}` as BaseTextKey) }));

const modeItems = computed(() => items(MODES, 'agentImprove.settings.mode'));
const tryItems = computed(() => items(TRY, 'agentImprove.settings.try'));
const whenItems = computed(() => items(WHEN, 'agentImprove.settings.when'));

const oneOf =
	<T extends string>(values: T[]) =>
	(value: unknown): value is T =>
		values.some((item) => item === value);

function setMode(value: unknown) {
	if (oneOf(MODES)(value)) settings.value.mode = value;
}
function setTry(value: unknown) {
	if (oneOf(TRY)(value)) settings.value.tryWhat = value;
}
function setWhen(value: unknown) {
	if (oneOf(WHEN)(value)) settings.value.when = value;
}

const off = computed(() => settings.value.mode === 'off');

const modeHint = computed(() =>
	props.demo && settings.value.mode === 'apply'
		? i18n.baseText('agentImprove.settings.mode.apply.description', {
				interpolate: { name: FIXTURE_PROJECT_REVIEWER },
			})
		: i18n.baseText('agentImprove.settings.mode.hint'),
);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Keeps the valid addresses once each. A value that is not an address is dropped. */
function setEmails(values: TagsInputValue[]) {
	const emails = values
		.filter((value): value is string => typeof value === 'string')
		.map((value) => value.trim())
		.filter((value) => EMAIL.test(value));
	settings.value.emails = [...new Set(emails)];
}
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agentImprove.settings.section')"
		:description="i18n.baseText('agentImprove.settings.description')"
		data-test-id="agent-improve-settings"
	>
		<div :class="$style.content">
			<N8nText
				v-if="!demo"
				tag="p"
				size="small"
				color="text-light"
				:class="$style.local"
				data-test-id="agent-improve-settings-local"
				>{{ i18n.baseText('agentImprove.settings.local') }}</N8nText
			>
			<div :class="shared.settingRow">
				<div :class="shared.settingLabel">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
						i18n.baseText('agentImprove.settings.mode')
					}}</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">{{ modeHint }}</N8nText>
				</div>
				<div :class="shared.settingControlWide">
					<N8nSelect2
						:model-value="settings.mode"
						:items="modeItems"
						:disabled="disabled"
						size="medium"
						:aria-label="i18n.baseText('agentImprove.settings.mode')"
						data-test-id="agent-improve-mode"
						@update:model-value="setMode"
					/>
				</div>
			</div>

			<div :class="shared.settingRow">
				<div :class="shared.settingLabel">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
						i18n.baseText('agentImprove.settings.try')
					}}</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">{{
						i18n.baseText('agentImprove.settings.try.hint')
					}}</N8nText>
				</div>
				<div :class="shared.settingControlWide">
					<N8nSelect2
						:model-value="settings.tryWhat"
						:items="tryItems"
						:disabled="disabled || off"
						size="medium"
						:aria-label="i18n.baseText('agentImprove.settings.try')"
						data-test-id="agent-improve-try"
						@update:model-value="setTry"
					/>
				</div>
			</div>

			<div :class="shared.settingRow">
				<div :class="shared.settingLabel">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
						i18n.baseText('agentImprove.settings.when')
					}}</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">{{
						i18n.baseText('agentImprove.settings.when.hint')
					}}</N8nText>
				</div>
				<div :class="shared.settingControlWide">
					<N8nSelect2
						:model-value="settings.when"
						:items="whenItems"
						:disabled="disabled || off"
						size="medium"
						:aria-label="i18n.baseText('agentImprove.settings.when')"
						data-test-id="agent-improve-when"
						@update:model-value="setWhen"
					/>
				</div>
			</div>

			<div :class="shared.settingRow">
				<div :class="shared.settingLabel">
					<N8nText :id="emailsLabelId" step="sm" bold :class="shared.dataEntryLabel">{{
						i18n.baseText('agentImprove.settings.hears')
					}}</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">{{
						i18n.baseText('agentImprove.settings.hears.hint')
					}}</N8nText>
				</div>
				<div :class="$style.emails">
					<N8nTagsInput
						:model-value="settings.emails"
						size="medium"
						:placeholder="i18n.baseText('agentImprove.settings.hears.placeholder')"
						:disabled="disabled || off"
						:aria-labelledby="emailsLabelId"
						add-on-paste
						add-on-blur
						data-test-id="agent-improve-emails"
						@update:model-value="setEmails"
					/>
				</div>
			</div>
		</div>
	</AgentPanel>
</template>

<style module lang="scss">
// The same spacing as the Advanced panel: rows apart by `sm`.
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.local {
	margin: 0;
}

// The width of a wide control. The shared wide control class stretches every button inside it,
// and that hides the text of a tag, so this wrapper takes the width instead.
.emails {
	flex: 0 1 var(--agent-setting-control-wide);
	width: var(--agent-setting-control-wide);
	max-width: 100%;
	min-width: min(100%, var(--agent-setting-control-wide));
}
</style>
