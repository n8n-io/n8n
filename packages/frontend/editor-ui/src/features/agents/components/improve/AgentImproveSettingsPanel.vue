<script setup lang="ts">
/**
 * How Improve works, as the "Improve" panel of the agent Settings tab. Three groups: what Improve
 * does with a change it finds (the mode), what it tries and when, and who hears about it and
 * where. A change applies at once.
 *
 * Fixture data: the backend does not keep these settings yet. They stay in this browser, with the
 * defaults, the reviewer and the people from `utils/improveFixtures.ts`.
 */
import {
	N8nActionDropdown,
	N8nButton,
	N8nIconButton,
	N8nRadioGroup,
	N8nRadioGroupItem,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { useLocalStorage } from '@vueuse/core';
import { computed, useId } from 'vue';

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

defineProps<{ disabled?: boolean }>();

const i18n = useI18n();
const usersStore = useUsersStore();
const ids = { mode: useId(), hears: useId(), try: useId(), when: useId(), channel: useId() };

const settings = useLocalStorage<ImproveSettings>(
	'N8N_AGENT_IMPROVE_SETTINGS',
	{ ...FIXTURE_SETTINGS },
	{ mergeDefaults: true },
);

// The owner of the agent is the user who is signed in, until the backend names one.
const ownerName = computed(
	() => usersStore.currentUser?.firstName || usersStore.currentUser?.email || '',
);

const MODES: ImproveMode[] = ['off', 'suggest', 'apply'];
const TRY: ImproveTry[] = ['both', 'newer', 'cheaper'];
const WHEN: ImproveWhen[] = ['newModel', 'weekly'];
const CHANNEL: ImproveChannel[] = ['inbox', 'inboxSlack', 'inboxEmail'];

const items = <T extends string>(values: T[], prefix: string) =>
	values.map((value) => ({ value, label: i18n.baseText(`${prefix}.${value}` as BaseTextKey) }));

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
		data-test-id="agent-improve-settings"
	>
		<div :class="$style.panel">
			<section :class="$style.group" :aria-labelledby="ids.mode">
				<N8nText :id="ids.mode" tag="h4" size="small" bold color="text-dark">{{
					i18n.baseText('agentImprove.settings.mode')
				}}</N8nText>
				<N8nRadioGroup
					:model-value="settings.mode"
					:aria-labelledby="ids.mode"
					:disabled="disabled"
					:class="$style.modes"
					data-test-id="agent-improve-mode"
					@update:model-value="setMode"
				>
					<N8nRadioGroupItem value="off" :label="i18n.baseText('agentImprove.settings.mode.off')" />
					<N8nRadioGroupItem
						value="suggest"
						:label="i18n.baseText('agentImprove.settings.mode.suggest')"
					/>
					<N8nRadioGroupItem
						value="apply"
						:label="i18n.baseText('agentImprove.settings.mode.apply')"
						:description="
							i18n.baseText('agentImprove.settings.mode.apply.description', {
								interpolate: { name: FIXTURE_PROJECT_REVIEWER },
							})
						"
					/>
				</N8nRadioGroup>
			</section>

			<section :class="$style.group">
				<div :class="$style.row">
					<N8nText tag="label" :for="ids.try" size="small" color="text-dark">{{
						i18n.baseText('agentImprove.settings.try')
					}}</N8nText>
					<N8nSelect2
						:id="ids.try"
						:model-value="settings.tryWhat"
						:items="tryItems"
						:disabled="disabled || off"
						size="small"
						:class="$style.select"
						data-test-id="agent-improve-try"
						@update:model-value="setTry"
					/>
				</div>
				<div :class="$style.row">
					<N8nText tag="label" :for="ids.when" size="small" color="text-dark">{{
						i18n.baseText('agentImprove.settings.when')
					}}</N8nText>
					<N8nSelect2
						:id="ids.when"
						:model-value="settings.when"
						:items="whenItems"
						:disabled="disabled || off"
						size="small"
						:class="$style.select"
						data-test-id="agent-improve-when"
						@update:model-value="setWhen"
					/>
				</div>
			</section>

			<section :class="$style.group" :aria-labelledby="ids.hears">
				<N8nText :id="ids.hears" tag="h4" size="small" bold color="text-dark">{{
					i18n.baseText('agentImprove.settings.hears')
				}}</N8nText>
				<ul :class="$style.people" data-test-id="agent-improve-people">
					<li :class="$style.person">
						<N8nText size="small" color="text-dark">{{ ownerName }}</N8nText>
					</li>
					<li v-for="name in settings.people" :key="name" :class="$style.person">
						<N8nText size="small" color="text-dark">{{ name }}</N8nText>
						<N8nIconButton
							variant="ghost"
							size="mini"
							icon="x"
							:disabled="disabled || off"
							:aria-label="
								i18n.baseText('agentImprove.settings.hears.remove', { interpolate: { name } })
							"
							@click="removePerson(name)"
						/>
					</li>
				</ul>
				<div :class="$style.peopleFooter">
					<N8nActionDropdown
						v-if="addable.length"
						:items="addable"
						:disabled="disabled || off"
						placement="bottom-start"
						data-test-id="agent-improve-add-person"
						@select="addPerson"
					>
						<template #activator>
							<N8nButton variant="ghost" size="small" icon="plus" :disabled="disabled || off">{{
								i18n.baseText('agentImprove.settings.hears.add')
							}}</N8nButton>
						</template>
					</N8nActionDropdown>
				</div>
				<div :class="$style.row">
					<N8nText tag="label" :for="ids.channel" size="small" color="text-dark">{{
						i18n.baseText('agentImprove.settings.channel')
					}}</N8nText>
					<N8nSelect2
						:id="ids.channel"
						:model-value="settings.channel"
						:items="channelItems"
						:disabled="disabled || off"
						size="small"
						:class="$style.select"
						data-test-id="agent-improve-channel"
						@update:model-value="setChannel"
					/>
				</div>
			</section>
		</div>
	</AgentPanel>
</template>

<style module lang="scss">
// Three groups, set apart by space. Inside a group the rows sit close.
.panel {
	--improve-settings--label: 4rem;

	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);

	h4 {
		margin: 0;
	}
}

.modes {
	// The DS radio fills its checked state with the brand token. Agents use the V4 near-black
	// primary for a selected state, as on the solid button, so the group points both at it.
	--background--brand: var(--color--primary);
	--background--brand--hover: var(--color--primary);

	gap: var(--spacing--xs);
}

// A label, then its control. Every row uses the same label column, so the controls start on one
// line. A longer translated label wraps in its column.
.row {
	display: grid;
	grid-template-columns: var(--improve-settings--label) minmax(0, 15rem);
	align-items: center;
	column-gap: var(--spacing--sm);
	min-height: var(--height--lg);
}

.select {
	width: 100%;
}

.people {
	display: flex;
	flex-direction: column;
	margin: 0;
	padding: 0;
	list-style: none;
}

.person {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	min-height: var(--height--md);
}

.peopleFooter {
	display: flex;
	margin-inline-start: calc(-1 * var(--spacing--2xs));
}
</style>
