<script setup lang="ts">
/**
 * How Improve works, as the "Improve" panel of the agent Settings tab. It uses the setting rows of
 * the other Settings panels: a label and a hint on the left, the control on the right. A change
 * applies at once.
 *
 * Fixture data: the backend does not keep these settings yet. They stay in this browser, with the
 * defaults, the reviewer and the people from `utils/improveFixtures.ts`.
 */
import {
	N8nActionDropdown,
	N8nButton,
	N8nIconButton,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { useLocalStorage } from '@vueuse/core';
import { computed } from 'vue';

import AgentPanel from '@/features/agents/components/AgentPanel.vue';
import {
	FIXTURE_PROJECT_PEOPLE,
	FIXTURE_PROJECT_REVIEWER,
	FIXTURE_SETTINGS,
	type ImproveChannel,
	type ImproveMode,
	type ImproveSettings,
	type ImproveTry,
	type ImproveWhen,
} from '@/features/agents/utils/improveFixtures';
import shared from '@/features/agents/styles/agent-panel.module.scss';

defineProps<{ disabled?: boolean }>();

const i18n = useI18n();
const usersStore = useUsersStore();

const settings = useLocalStorage<ImproveSettings>(
	'N8N_AGENT_IMPROVE_SETTINGS',
	{ ...FIXTURE_SETTINGS },
	{ mergeDefaults: true },
);

// The owner of the agent is the user who is signed in, until the backend names one. The owner
// always hears about a change. The people that the user added show in rows under it.
const ownerName = computed(
	() => usersStore.currentUser?.firstName || usersStore.currentUser?.email || '',
);

const MODES: ImproveMode[] = ['off', 'suggest', 'apply'];
const TRY: ImproveTry[] = ['both', 'newer', 'cheaper'];
const WHEN: ImproveWhen[] = ['newModel', 'weekly'];
const CHANNEL: ImproveChannel[] = ['inbox', 'inboxSlack', 'inboxEmail'];

const items = <T extends string>(values: T[], prefix: string) =>
	values.map((value) => ({ value, label: i18n.baseText(`${prefix}.${value}` as BaseTextKey) }));

const modeItems = computed(() => items(MODES, 'agentImprove.settings.mode'));
const tryItems = computed(() => items(TRY, 'agentImprove.settings.try'));
const whenItems = computed(() => items(WHEN, 'agentImprove.settings.when'));
const channelItems = computed(() => items(CHANNEL, 'agentImprove.settings.channel'));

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
function setChannel(value: unknown) {
	if (oneOf(CHANNEL)(value)) settings.value.channel = value;
}

const off = computed(() => settings.value.mode === 'off');

const modeHint = computed(() =>
	settings.value.mode === 'apply'
		? i18n.baseText('agentImprove.settings.mode.apply.description', {
				interpolate: { name: FIXTURE_PROJECT_REVIEWER },
			})
		: i18n.baseText('agentImprove.settings.mode.hint'),
);

const addable = computed(() =>
	FIXTURE_PROJECT_PEOPLE.filter((name) => !settings.value.people.includes(name)).map((name) => ({
		id: name,
		label: name,
	})),
);

function addPerson(name: string) {
	if (!settings.value.people.includes(name))
		settings.value.people = [...settings.value.people, name];
}
function removePerson(name: string) {
	settings.value.people = settings.value.people.filter((item) => item !== name);
}
</script>

<template>
	<AgentPanel
		:header="i18n.baseText('agentImprove.settings.section')"
		:description="i18n.baseText('agentImprove.settings.description')"
		data-test-id="agent-improve-settings"
	>
		<div :class="$style.content">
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

			<div :class="$style.settingGroup">
				<div :class="shared.settingRow">
					<div :class="shared.settingLabel">
						<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
							i18n.baseText('agentImprove.settings.hears')
						}}</N8nText>
						<N8nText
							size="small"
							:class="shared.dataEntrySubLabel"
							data-test-id="agent-improve-people"
							>{{ ownerName }}</N8nText
						>
					</div>
					<N8nActionDropdown
						v-if="addable.length"
						:items="addable"
						:disabled="disabled || off"
						placement="bottom-end"
						:class="shared.settingControl"
						data-test-id="agent-improve-add-person"
						@select="addPerson"
					>
						<template #activator>
							<N8nButton variant="outline" size="medium" icon="plus" :disabled="disabled || off">{{
								i18n.baseText('agentImprove.settings.hears.add')
							}}</N8nButton>
						</template>
					</N8nActionDropdown>
				</div>
				<div v-if="settings.people.length" :class="$style.subSettings">
					<div
						v-for="name in settings.people"
						:key="name"
						:class="shared.settingRow"
						data-test-id="agent-improve-person"
					>
						<div :class="shared.settingLabel">
							<N8nText step="sm" :class="shared.dataEntryLabel">{{ name }}</N8nText>
						</div>
						<N8nIconButton
							variant="ghost"
							size="small"
							icon="x"
							:disabled="disabled || off"
							:class="shared.settingControl"
							:aria-label="
								i18n.baseText('agentImprove.settings.hears.remove', { interpolate: { name } })
							"
							@click="removePerson(name)"
						/>
					</div>
				</div>
			</div>

			<div :class="shared.settingRow">
				<div :class="shared.settingLabel">
					<N8nText step="sm" bold :class="shared.dataEntryLabel">{{
						i18n.baseText('agentImprove.settings.channel')
					}}</N8nText>
					<N8nText size="small" :class="shared.dataEntrySubLabel">{{
						i18n.baseText('agentImprove.settings.channel.hint')
					}}</N8nText>
				</div>
				<div :class="shared.settingControlWide">
					<N8nSelect2
						:model-value="settings.channel"
						:items="channelItems"
						:disabled="disabled || off"
						size="medium"
						:aria-label="i18n.baseText('agentImprove.settings.channel')"
						data-test-id="agent-improve-channel"
						@update:model-value="setChannel"
					/>
				</div>
			</div>
		</div>
	</AgentPanel>
</template>

<style module lang="scss">
// The same spacing as the Advanced panel: rows apart by `sm`, a nested row indented with a line.
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.settingGroup {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.subSettings {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-left: var(--spacing--sm);
	border-left: var(--border);
}
</style>
