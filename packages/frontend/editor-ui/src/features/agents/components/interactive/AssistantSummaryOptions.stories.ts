import type { Meta, StoryFn } from '@storybook/vue3-vite';
import { ref } from 'vue';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nChatMessage,
	N8nIcon,
	N8nText,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import type {
	N8nChatInteractionInput,
	N8nChatResumeValue,
} from '@/features/ai/shared/agentsChat/n8nChatInteraction';

import N8nChatActionCard from './N8nChatActionCard.vue';

const OPTION_1_CARD: N8nChatInteractionInput = {
	card: {
		title: 'Morning News Brief — Updated',
		message:
			'Now curates up to 5 positive stories daily (headline, 1-sentence summary, source link).',
		components: [
			{
				type: 'fields',
				fields: [
					{
						label: 'Instructions',
						value:
							'Excludes conflict, crime, disasters, politics, scandals & downturns; prefers reputable sources; lists fewer rather than padding.',
					},
					{
						label: 'Daily task',
						value: 'Renamed to "Morning good news brief" · 09:00 (instance timezone)',
					},
					{
						label: 'Unchanged',
						value: 'OpenAI (gpt-6.1-terra) · Web search · Memory · n8n Chat',
					},
					{
						label: 'Delivery',
						value: 'Saved in Sessions tab only (n8n Chat replies on incoming messages)',
					},
					{
						label: 'Status',
						value: 'Draft — publish to start the daily task and enable n8n Chat',
					},
				],
			},
			{ type: 'divider' },
			{ type: 'button', label: 'Publish agent', value: 'publish', style: 'primary' },
			{ type: 'button', label: 'Try in Test', value: 'open_test', style: 'default' },
			{ type: 'button', label: 'Add Slack / Telegram', value: 'add_channel', style: 'default' },
		],
	},
};

const OPTION_2_CARD: N8nChatInteractionInput = {
	card: {
		title: 'Morning News Brief — Updated',
		message:
			'Finds up to 5 positive stories daily with headline, 1-sentence summary, and source link.',
		components: [
			{
				type: 'table',
				columns: ['Area', 'State', 'Details'],
				rows: [
					[
						'Instructions',
						{ badge: 'Updated', tone: 'primary' },
						'Filters out conflict, crime, disasters, politics, scandals & downturns; lists fewer instead of padding.',
					],
					[
						'Daily task',
						{ badge: 'Renamed', tone: 'primary' },
						'"Morning good news brief" · 09:00 (instance timezone)',
					],
					[
						'Setup',
						{ badge: 'Kept', tone: 'neutral' },
						'OpenAI (gpt-6.1-terra), Web search, Memory, n8n Chat',
					],
					[
						'Delivery',
						{ badge: 'Sessions only', tone: 'info' },
						'Saved to Sessions tab (add Slack, Telegram, Teams, or Discord for push delivery)',
					],
				],
			},
			{
				type: 'callout',
				theme: 'warning',
				title: 'Not published yet',
				text: 'The daily task only starts and n8n Chat only replies after you publish.',
			},
			{ type: 'button', label: 'Publish agent', value: 'publish', style: 'primary' },
			{ type: 'button', label: 'Try in Test', value: 'open_test', style: 'default' },
			{ type: 'button', label: 'Add delivery channel', value: 'add_channel', style: 'default' },
		],
	},
};

const OPTION_3_PROPOSED_JSON = {
	card: {
		title: 'Morning News Brief updated',
		message: 'Up to 5 positive stories daily — headline, 1-sentence summary, and source link.',
		components: [
			{
				type: 'collapsible',
				label: 'What changed (2)',
				defaultOpen: false,
				items: [
					{
						label: 'Instructions',
						detail:
							'Excludes conflict, crime, disasters, deaths, political fights, scandals, and downturns. Prefers reputable sources and lists fewer if 5 are not found.',
					},
					{
						label: 'Daily task',
						detail:
							'Renamed to "Morning good news brief" and updated to match. Still runs at 09:00 (instance timezone).',
					},
				],
			},
			{
				type: 'badge_list',
				label: 'Kept',
				items: ['gpt-6.1-terra', 'Web search', 'Memory', 'n8n Chat'],
			},
			{
				type: 'callout',
				theme: 'warning',
				text: 'Draft — publish to activate the 09:00 daily task and n8n Chat.',
				action: { label: 'Publish', value: 'publish', style: 'primary' },
			},
			{
				type: 'callout',
				theme: 'info',
				text: 'Briefs save to Sessions only. Connect a channel for morning delivery.',
				action: {
					type: 'select',
					id: 'delivery_channel',
					placeholder: 'Add channel...',
					options: ['Slack', 'Telegram', 'Teams', 'Discord'],
				},
			},
		],
	},
};

const OPTION_4_PROPOSED_JSON = {
	card: {
		header: {
			title: 'Morning News Brief',
			badge: { label: 'Draft', tone: 'warning' },
			subtitle: 'Up to 5 positive stories daily · headline, 1-sentence summary, source link',
		},
		components: [
			{
				type: 'kv_grid',
				columns: 2,
				items: [
					{ label: 'Schedule', value: 'Daily at 09:00' },
					{ label: 'Model', value: 'OpenAI · gpt-6.1-terra' },
					{ label: 'Tools', value: 'Web search, Memory' },
					{ label: 'Output', value: 'Sessions tab · n8n Chat' },
				],
			},
			{ type: 'divider' },
			{
				type: 'change_list',
				items: [
					{
						tag: 'Updated',
						label: 'Instructions',
						summary: 'Good-news filter + reputable sources only',
					},
					{ tag: 'Renamed', label: 'Daily task', summary: '"Morning good news brief"' },
				],
			},
			{ type: 'divider' },
			{
				type: 'action_list',
				title: 'Next steps',
				items: [
					{
						status: 'required',
						label: 'Publish to start the 09:00 schedule and enable n8n Chat',
						button: { label: 'Publish', value: 'publish', style: 'primary' },
					},
					{
						status: 'optional',
						label: 'Deliver each morning to Slack, Telegram, Teams, or Discord',
						button: { label: 'Add channel', value: 'add_channel', style: 'default' },
					},
					{
						status: 'optional',
						label: 'Run a preview right now',
						button: { label: 'Open Test', value: 'open_test', style: 'default' },
					},
				],
			},
		],
	},
};

const meta: Meta = {
	title: 'Areas/Agents/AssistantSummaryExplorations',
	parameters: {
		docs: {
			description: {
				component:
					'Design explorations for replacing the AI Assistant post-build wall of text with structured Rich UI blocks — comparing what works today with `N8nChatActionCard` vs. proposed extensions (`table`, `callout`, `collapsible`, `badge_list`, `kv_grid`, `action_list`).',
			},
		},
	},
};

export default meta;

export const BeforeWallOfText: StoryFn = () => ({
	components: { N8nChatMessage, N8nText },
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 12px;">
			<N8nText size="small" color="text-light">
				Baseline: current AI Assistant prose response (~190 words, 6 paragraphs + bullets).
			</N8nText>
			<N8nChatMessage role="assistant">
				<div style="display: flex; flex-direction: column; gap: 10px; line-height: 1.55; font-size: 14px;">
					<p style="margin: 0;">Next I'll finish setup for the n8n Chat channel.</p>
					<p style="margin: 0;">
						Morning News Brief now looks only for good news. Each day it finds up to five positive
						stories from today, with a headline, a one-sentence summary and a source link for each.
					</p>
					<p style="margin: 0;"><strong>What I changed:</strong></p>
					<ul style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px;">
						<li>
							<strong>Instructions:</strong> It now leaves out stories mainly about conflict, crime,
							disasters, deaths, political fights, scandals or economic downturns. It prefers
							reputable sources. If it can't find five good-news stories, it lists fewer and says so
							instead of adding other news.
						</li>
						<li>
							<strong>Daily task:</strong> I renamed it "Morning good news brief" and updated what it
							does to match. It still runs at 09:00 on your n8n instance's timezone.
						</li>
					</ul>
					<p style="margin: 0;">
						I kept the rest of your setup: the OpenAI model (gpt-6.1-terra), web search, memory and
						the n8n Chat channel.
					</p>
					<p style="margin: 0;">
						<strong>Where the brief appears:</strong> The daily brief is saved as a session in the
						Sessions tab. It isn't sent anywhere else, because n8n Chat only replies when someone
						writes to the agent. I can add Slack, Telegram, Teams or Discord if you want it delivered
						to you each morning.
					</p>
					<p style="margin: 0;">
						<strong>Before it runs:</strong> The agent isn't published yet. The daily task only starts
						and n8n Chat only answers once it's published. I can publish it for you.
					</p>
					<p style="margin: 0;">You can try it now in Test.</p>
					<p style="margin: 0; color: var(--color--text--tint-1); font-size: 13px;">
						💡 Tip: You can ask me to remember how you like things done. I'll save it as a preference
						and follow it in our future conversations. You can also add preferences yourself in
						Settings.
					</p>
				</div>
			</N8nChatMessage>
		</div>
	`,
});

export const Option1_CurrentRichCards: StoryFn = () => ({
	components: { N8nButton, N8nChatActionCard, N8nChatMessage, N8nText },
	setup() {
		const resolved = ref<N8nChatResumeValue | undefined>(undefined);
		const showJson = ref(false);

		return {
			input: OPTION_1_CARD,
			jsonText: JSON.stringify(OPTION_1_CARD, null, 2),
			resolved,
			showJson,
			onSubmit: (value: N8nChatResumeValue) => {
				resolved.value = value;
			},
			reset: () => {
				resolved.value = undefined;
			},
		};
	},
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 14px;">
			<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
				<div>
					<N8nText bold>Option 1 — Today's Rich Card (Zero Schema Changes)</N8nText>
					<br />
					<N8nText size="small" color="text-light">
						Uses the real N8nChatActionCard with existing fields + divider + button blocks.
					</N8nText>
				</div>
				<div style="display: flex; gap: 6px;">
					<N8nButton size="xsmall" variant="outline" @click="showJson = !showJson">
						{{ showJson ? 'Hide JSON' : 'Show JSON' }}
					</N8nButton>
					<N8nButton v-if="resolved" size="xsmall" variant="outline" @click="reset">Reset</N8nButton>
				</div>
			</div>

			<N8nChatMessage role="assistant">
				<N8nChatActionCard
					:input="input"
					:resolved-value="resolved"
					:disabled="Boolean(resolved)"
					@submit="onSubmit"
				/>
			</N8nChatMessage>

			<N8nText v-if="resolved" size="xsmall" color="text-light">
				Action emitted: <code>{{ JSON.stringify(resolved) }}</code>
			</N8nText>

			<pre
				v-if="showJson"
				style="margin: 0; padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 11px; overflow: auto; max-height: 320px;"
			>{{ jsonText }}</pre>
		</div>
	`,
});

export const Option2_CompactTableAndCallout: StoryFn = () => ({
	components: { N8nButton, N8nChatActionCard, N8nChatMessage, N8nText },
	setup() {
		const resolved = ref<N8nChatResumeValue | undefined>(undefined);
		const showJson = ref(false);

		return {
			input: OPTION_2_CARD,
			resolved,
			showJson,
			jsonText: JSON.stringify(OPTION_2_CARD, null, 2),
			onSubmit: (value: N8nChatResumeValue) => {
				resolved.value = value;
			},
			reset: () => {
				resolved.value = undefined;
			},
		};
	},
	template: `
		<div style="max-width: 680px; display: flex; flex-direction: column; gap: 14px;">
			<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
				<div>
					<N8nText bold>Option 2 — Live: Compact Table + Warning Callout (Real N8nChatActionCard)</N8nText>
					<br />
					<N8nText size="small" color="text-light">
						Rendered directly by <code>N8nChatActionCard</code> using the new <code>table</code> and <code>callout</code> blocks.
					</N8nText>
				</div>
				<div style="display: flex; gap: 6px;">
					<N8nButton size="xsmall" variant="outline" @click="showJson = !showJson">
						{{ showJson ? 'Hide JSON' : 'Show JSON' }}
					</N8nButton>
					<N8nButton v-if="resolved" size="xsmall" variant="outline" @click="reset">
						Reset
					</N8nButton>
				</div>
			</div>

			<N8nChatMessage role="assistant">
				<N8nChatActionCard
					:input="input"
					:resolved-value="resolved"
					:disabled="Boolean(resolved)"
					@submit="onSubmit"
				/>
			</N8nChatMessage>

			<N8nText v-if="resolved" size="xsmall" color="text-light">
				Action emitted: <code>{{ JSON.stringify(resolved) }}</code>
			</N8nText>

			<pre
				v-if="showJson"
				style="margin: 0; padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 11px; overflow: auto; max-height: 320px;"
			>{{ jsonText }}</pre>
		</div>
	`,
});

export const Option3_CollapsibleDiffAndInlineActions: StoryFn = () => ({
	components: {
		N8nBadge,
		N8nButton,
		N8nCallout,
		N8nChatMessage,
		N8nIcon,
		N8nOption,
		N8nSelect,
		N8nText,
	},
	setup() {
		const changesOpen = ref(false);
		const selectedChannel = ref<string | undefined>(undefined);
		const actionTaken = ref<string | null>(null);
		const showJson = ref(false);

		return {
			changesOpen,
			selectedChannel,
			actionTaken,
			showJson,
			keptChips: ['gpt-6.1-terra', 'Web search', 'Memory', 'n8n Chat'],
			jsonText: JSON.stringify(OPTION_3_PROPOSED_JSON, null, 2),
		};
	},
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 14px;">
			<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
				<div>
					<N8nText bold>Option 3 — Proposed: Progressive Disclosure (Collapsible + Chips + Callout CTAs)</N8nText>
					<br />
					<N8nText size="small" color="text-light">
						Minimizes vertical height by folding long change details and attaching actions directly to callouts.
					</N8nText>
				</div>
				<div style="display: flex; gap: 6px;">
					<N8nButton size="xsmall" variant="outline" @click="showJson = !showJson">
						{{ showJson ? 'Hide JSON' : 'Show JSON' }}
					</N8nButton>
					<N8nButton
						v-if="actionTaken || selectedChannel"
						size="xsmall"
						variant="outline"
						@click="actionTaken = null; selectedChannel = undefined"
					>
						Reset
					</N8nButton>
				</div>
			</div>

			<N8nChatMessage role="assistant">
				<div style="display: flex; flex-direction: column; gap: 10px;">
					<div>
						<N8nText bold>Morning News Brief now curates good news only.</N8nText>
						<div style="margin-top: 2px;">
							<N8nText size="small" color="text-light">
								Up to 5 positive stories daily — headline, 1-sentence summary, and source link.
							</N8nText>
						</div>
					</div>

					<!-- Collapsible changes block -->
					<div style="border: 1px solid var(--border-color); border-radius: var(--radius--sm); overflow: hidden;">
						<button
							type="button"
							style="width: 100%; display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; background: var(--color--background--light-2); border: none; cursor: pointer; color: inherit; font: inherit;"
							@click="changesOpen = !changesOpen"
						>
							<span style="display: flex; align-items: center; gap: 6px;">
								<N8nIcon :icon="changesOpen ? 'chevron-down' : 'chevron-right'" size="small" />
								<N8nText size="small" bold>What changed (2)</N8nText>
								<N8nText size="xsmall" color="text-light">Instructions · Daily task</N8nText>
							</span>
							<N8nText size="xsmall" color="text-light">{{ changesOpen ? 'Hide' : 'Details' }}</N8nText>
						</button>
						<div
							v-if="changesOpen"
							style="padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--border-color); font-size: 13px; line-height: 1.45;"
						>
							<div>
								<strong>Instructions:</strong> Excludes conflict, crime, disasters, deaths, political
								fights, scandals, or economic downturns. Prefers reputable sources and lists fewer if
								5 positive stories aren't found.
							</div>
							<div>
								<strong>Daily task:</strong> Renamed to <em>"Morning good news brief"</em> and updated
								to match. Still runs at 09:00 (instance timezone).
							</div>
						</div>
					</div>

					<!-- Kept setup chip row -->
					<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
						<N8nText size="xsmall" color="text-light">Kept:</N8nText>
						<N8nBadge v-for="chip in keptChips" :key="chip" theme="tertiary" size="xsmall">
							{{ chip }}
						</N8nBadge>
					</div>

					<!-- Actionable callouts -->
					<N8nCallout theme="warning" slim>
						Not published yet — daily task (09:00) and n8n Chat stay paused until published.
						<template #trailingContent>
							<N8nButton
								size="xsmall"
								variant="solid"
								@click="actionTaken = 'publish'"
							>
								Publish
							</N8nButton>
						</template>
					</N8nCallout>

					<N8nCallout theme="info" slim>
						Saved in <strong>Sessions</strong> only. Add a channel for morning push delivery.
						<template #trailingContent>
							<div style="width: 140px;">
								<N8nSelect
									v-model="selectedChannel"
									size="small"
									placeholder="Add channel..."
									@update:model-value="actionTaken = 'add_channel:' + $event"
								>
									<N8nOption label="Slack" value="slack" />
									<N8nOption label="Telegram" value="telegram" />
									<N8nOption label="Microsoft Teams" value="teams" />
									<N8nOption label="Discord" value="discord" />
								</N8nSelect>
							</div>
						</template>
					</N8nCallout>

					<div style="display: flex; align-items: center; gap: 8px;">
						<N8nButton size="small" variant="outline" @click="actionTaken = 'open_test'">
							Try in Test
						</N8nButton>
					</div>
				</div>
			</N8nChatMessage>

			<N8nText v-if="actionTaken" size="xsmall" color="text-light">
				Action emitted: <code>{{ actionTaken }}</code>
			</N8nText>

			<pre
				v-if="showJson"
				style="margin: 0; padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 11px; overflow: auto; max-height: 320px;"
			>{{ jsonText }}</pre>
		</div>
	`,
});

export const Option4_AgentBuildReceipt: StoryFn = () => ({
	components: { N8nBadge, N8nButton, N8nChatMessage, N8nIcon, N8nText },
	setup() {
		const actionTaken = ref<string | null>(null);
		const showJson = ref(false);

		const specs = [
			{ label: 'Schedule', value: 'Daily · 09:00' },
			{ label: 'Model', value: 'OpenAI · gpt-6.1-terra' },
			{ label: 'Tools', value: 'Web search, Memory' },
			{ label: 'Delivery', value: 'Sessions tab · n8n Chat' },
		];

		const changes = [
			{
				tag: 'Updated',
				label: 'Instructions',
				summary: 'Good-news filter, reputable sources, no padding below 5',
			},
			{
				tag: 'Renamed',
				label: 'Daily task',
				summary: '"Morning good news brief" (09:00)',
			},
		];

		const nextSteps = [
			{
				id: 'publish',
				required: true,
				label: 'Publish to start the 09:00 schedule and enable n8n Chat',
				buttonLabel: 'Publish',
				variant: 'solid' as const,
			},
			{
				id: 'add_channel',
				required: false,
				label: 'Add Slack, Telegram, Teams, or Discord for push delivery',
				buttonLabel: 'Add channel',
				variant: 'outline' as const,
			},
			{
				id: 'open_test',
				required: false,
				label: 'Run a live preview now',
				buttonLabel: 'Open Test',
				variant: 'outline' as const,
			},
		];

		return {
			specs,
			changes,
			nextSteps,
			actionTaken,
			showJson,
			jsonText: JSON.stringify(OPTION_4_PROPOSED_JSON, null, 2),
		};
	},
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 14px;">
			<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
				<div>
					<N8nText bold>Option 4 — Proposed: Structured "Build Receipt" Card (kv_grid + change_list + action_list)</N8nText>
					<br />
					<N8nText size="small" color="text-light">
						Scannable spec grid at top, concise diff in the middle, and prioritized next-step rows at the bottom.
					</N8nText>
				</div>
				<div style="display: flex; gap: 6px;">
					<N8nButton size="xsmall" variant="outline" @click="showJson = !showJson">
						{{ showJson ? 'Hide JSON' : 'Show JSON' }}
					</N8nButton>
					<N8nButton v-if="actionTaken" size="xsmall" variant="outline" @click="actionTaken = null">
						Reset
					</N8nButton>
				</div>
			</div>

			<N8nChatMessage role="assistant">
				<div style="display: flex; flex-direction: column; gap: 12px; padding: 14px; border: 1px solid var(--border-color); border-radius: var(--radius--md); background: var(--color--background--light-3);">
					<!-- Header -->
					<div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;">
						<div>
							<div style="display: flex; align-items: center; gap: 8px;">
								<N8nText bold>Morning News Brief</N8nText>
								<N8nBadge theme="warning" size="xsmall">Draft</N8nBadge>
							</div>
							<N8nText size="small" color="text-light">
								Up to 5 positive stories daily · headline, 1-sentence summary, source link
							</N8nText>
						</div>
					</div>

					<!-- 2-col KV Grid -->
					<div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; padding: 10px; border-radius: var(--radius--sm); background: var(--color--background--light-2);">
						<div v-for="spec in specs" :key="spec.label" style="display: flex; flex-direction: column; gap: 2px;">
							<N8nText size="xsmall" color="text-light">{{ spec.label }}</N8nText>
							<N8nText size="small" bold>{{ spec.value }}</N8nText>
						</div>
					</div>

					<!-- Changes -->
					<div style="display: flex; flex-direction: column; gap: 6px;">
						<N8nText size="xsmall" color="text-light" bold>CHANGES</N8nText>
						<div
							v-for="change in changes"
							:key="change.label"
							style="display: flex; align-items: baseline; gap: 8px; font-size: 13px;"
						>
							<N8nBadge theme="secondary" size="xsmall">{{ change.tag }}</N8nBadge>
							<span><strong>{{ change.label }}:</strong> {{ change.summary }}</span>
						</div>
					</div>

					<hr style="border: none; border-top: 1px solid var(--border-color); margin: 0;" />

					<!-- Action list -->
					<div style="display: flex; flex-direction: column; gap: 8px;">
						<N8nText size="xsmall" color="text-light" bold>NEXT STEPS</N8nText>
						<div
							v-for="step in nextSteps"
							:key="step.id"
							style="display: flex; align-items: center; justify-content: space-between; gap: 12px;"
						>
							<div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
								<N8nIcon
									:icon="step.required ? 'triangle-alert' : 'circle-dashed'"
									size="small"
									:color="step.required ? 'warning' : 'text-light'"
								/>
								<N8nText size="small">{{ step.label }}</N8nText>
							</div>
							<N8nButton
								size="xsmall"
								:variant="step.variant"
								style="flex-shrink: 0;"
								@click="actionTaken = step.id"
							>
								{{ step.buttonLabel }}
							</N8nButton>
						</div>
					</div>
				</div>
			</N8nChatMessage>

			<N8nText v-if="actionTaken" size="xsmall" color="text-light">
				Action emitted: <code>{{ JSON.stringify({ type: 'button', value: actionTaken }) }}</code>
			</N8nText>

			<pre
				v-if="showJson"
				style="margin: 0; padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 11px; overflow: auto; max-height: 320px;"
			>{{ jsonText }}</pre>
		</div>
	`,
});

export const SideBySideComparison: StoryFn = () => ({
	components: {
		N8nBadge,
		N8nButton,
		N8nCallout,
		N8nChatActionCard,
		N8nChatMessage,
		N8nIcon,
		N8nText,
	},
	setup() {
		const activeTab = ref<'opt1' | 'opt2' | 'opt3' | 'opt4'>('opt2');
		const changesOpen = ref(false);

		return {
			activeTab,
			changesOpen,
			option1Card: OPTION_1_CARD,
			tabs: [
				{ id: 'opt1' as const, label: 'Option 1: Current Cards' },
				{ id: 'opt2' as const, label: 'Option 2: Table + Callout' },
				{ id: 'opt3' as const, label: 'Option 3: Collapsible + Chips' },
				{ id: 'opt4' as const, label: 'Option 4: Build Receipt' },
			],
		};
	},
	template: `
		<div style="max-width: 1200px; display: flex; flex-direction: column; gap: 16px;">
			<div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
				<N8nText size="small" bold>Compare Before vs:</N8nText>
				<N8nButton
					v-for="tab in tabs"
					:key="tab.id"
					size="xsmall"
					:variant="activeTab === tab.id ? 'solid' : 'outline'"
					@click="activeTab = tab.id"
				>
					{{ tab.label }}
				</N8nButton>
			</div>

			<div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; align-items: start;">
				<!-- Left: Before -->
				<div style="display: flex; flex-direction: column; gap: 8px;">
					<N8nText size="small" bold color="text-light">BEFORE (Current wall of text)</N8nText>
					<N8nChatMessage role="assistant">
						<div style="display: flex; flex-direction: column; gap: 8px; line-height: 1.5; font-size: 13px;">
							<p style="margin: 0;">Next I'll finish setup for the n8n Chat channel.</p>
							<p style="margin: 0;">
								Morning News Brief now looks only for good news. Each day it finds up to five
								positive stories from today, with a headline, a one-sentence summary and a source
								link for each.
							</p>
							<p style="margin: 0;"><strong>What I changed:</strong></p>
							<ul style="margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 4px;">
								<li>
									<strong>Instructions:</strong> It now leaves out stories mainly about conflict,
									crime, disasters, deaths, political fights, scandals or economic downturns. It
									prefers reputable sources. If it can't find five good-news stories, it lists fewer
									and says so instead of adding other news.
								</li>
								<li>
									<strong>Daily task:</strong> I renamed it "Morning good news brief" and updated
									what it does to match. It still runs at 09:00 on your n8n instance's timezone.
								</li>
							</ul>
							<p style="margin: 0;">
								I kept the rest of your setup: the OpenAI model (gpt-6.1-terra), web search, memory
								and the n8n Chat channel.
							</p>
							<p style="margin: 0;">
								<strong>Where the brief appears:</strong> The daily brief is saved as a session in
								the Sessions tab. It isn't sent anywhere else, because n8n Chat only replies when
								someone writes to the agent. I can add Slack, Telegram, Teams or Discord if you want
								it delivered to you each morning.
							</p>
							<p style="margin: 0;">
								<strong>Before it runs:</strong> The agent isn't published yet. The daily task only
								starts and n8n Chat only answers once it's published. I can publish it for you.
							</p>
							<p style="margin: 0;">You can try it now in Test.</p>
							<p style="margin: 0; color: var(--color--text--tint-1); font-size: 12px;">
								💡 Tip: You can ask me to remember how you like things done. I'll save it as a
								preference and follow it in our future conversations.
							</p>
						</div>
					</N8nChatMessage>
				</div>

				<!-- Right: Selected option -->
				<div style="display: flex; flex-direction: column; gap: 8px;">
					<N8nText size="small" bold color="text-light">AFTER ({{ tabs.find(t => t.id === activeTab)?.label }})</N8nText>

					<N8nChatMessage v-if="activeTab === 'opt1'" role="assistant">
						<N8nChatActionCard :input="option1Card" />
					</N8nChatMessage>

					<N8nChatMessage v-else-if="activeTab === 'opt2'" role="assistant">
						<div style="display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--border-color); border-radius: var(--radius--md); background: var(--color--background--light-3);">
							<div>
								<N8nText bold>Morning News Brief — Updated</N8nText>
								<div>
									<N8nText size="small" color="text-light">
										Up to 5 positive stories daily (headline, 1-sentence summary, source link).
									</N8nText>
								</div>
							</div>
							<table style="width: 100%; border-collapse: collapse; font-size: 12px;">
								<tbody>
									<tr style="border-bottom: 1px solid var(--border-color--light);">
										<td style="padding: 6px 6px 6px 0; font-weight: 600;">Instructions</td>
										<td style="padding: 6px;"><N8nBadge theme="secondary" size="xsmall">Updated</N8nBadge></td>
										<td style="padding: 6px 0 6px 6px;">Good-news filter + reputable sources; lists fewer rather than padding</td>
									</tr>
									<tr style="border-bottom: 1px solid var(--border-color--light);">
										<td style="padding: 6px 6px 6px 0; font-weight: 600;">Daily task</td>
										<td style="padding: 6px;"><N8nBadge theme="secondary" size="xsmall">Renamed</N8nBadge></td>
										<td style="padding: 6px 0 6px 6px;">"Morning good news brief" · 09:00</td>
									</tr>
									<tr style="border-bottom: 1px solid var(--border-color--light);">
										<td style="padding: 6px 6px 6px 0; font-weight: 600;">Setup</td>
										<td style="padding: 6px;"><N8nBadge theme="tertiary" size="xsmall">Kept</N8nBadge></td>
										<td style="padding: 6px 0 6px 6px;">gpt-6.1-terra · Web search · Memory · n8n Chat</td>
									</tr>
									<tr>
										<td style="padding: 6px 6px 6px 0; font-weight: 600;">Delivery</td>
										<td style="padding: 6px;"><N8nBadge theme="default" size="xsmall">Sessions</N8nBadge></td>
										<td style="padding: 6px 0 6px 6px;">Saved in Sessions only (add Slack/Telegram for push)</td>
									</tr>
								</tbody>
							</table>
							<N8nCallout theme="warning" slim>
								<strong>Draft</strong> — publish to start the 09:00 schedule and n8n Chat.
							</N8nCallout>
							<div style="display: flex; flex-wrap: wrap; gap: 6px;">
								<N8nButton size="small" variant="solid">Publish agent</N8nButton>
								<N8nButton size="small" variant="outline">Try in Test</N8nButton>
								<N8nButton size="small" variant="outline">Add channel</N8nButton>
							</div>
						</div>
					</N8nChatMessage>

					<N8nChatMessage v-else-if="activeTab === 'opt3'" role="assistant">
						<div style="display: flex; flex-direction: column; gap: 10px;">
							<div>
								<N8nText bold>Morning News Brief now curates good news only.</N8nText>
								<div>
									<N8nText size="small" color="text-light">
										Up to 5 positive stories daily — headline, 1-sentence summary, source link.
									</N8nText>
								</div>
							</div>
							<div style="border: 1px solid var(--border-color); border-radius: var(--radius--sm); overflow: hidden;">
								<button
									type="button"
									style="width: 100%; display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; background: var(--color--background--light-2); border: none; cursor: pointer; color: inherit; font: inherit;"
									@click="changesOpen = !changesOpen"
								>
									<span style="display: flex; align-items: center; gap: 6px;">
										<N8nIcon :icon="changesOpen ? 'chevron-down' : 'chevron-right'" size="small" />
										<N8nText size="small" bold>What changed (2)</N8nText>
									</span>
									<N8nText size="xsmall" color="text-light">{{ changesOpen ? 'Hide' : 'Details' }}</N8nText>
								</button>
								<div v-if="changesOpen" style="padding: 10px; border-top: 1px solid var(--border-color); font-size: 12px; display: flex; flex-direction: column; gap: 6px;">
									<div><strong>Instructions:</strong> Excludes conflict, crime, disasters, politics, scandals & downturns; prefers reputable sources.</div>
									<div><strong>Daily task:</strong> Renamed to "Morning good news brief" · 09:00.</div>
								</div>
							</div>
							<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
								<N8nText size="xsmall" color="text-light">Kept:</N8nText>
								<N8nBadge theme="tertiary" size="xsmall">gpt-6.1-terra</N8nBadge>
								<N8nBadge theme="tertiary" size="xsmall">Web search</N8nBadge>
								<N8nBadge theme="tertiary" size="xsmall">Memory</N8nBadge>
								<N8nBadge theme="tertiary" size="xsmall">n8n Chat</N8nBadge>
							</div>
							<N8nCallout theme="warning" slim>
								Not published yet — schedule and n8n Chat stay paused.
								<template #trailingContent>
									<N8nButton size="xsmall" variant="solid">Publish</N8nButton>
								</template>
							</N8nCallout>
							<N8nCallout theme="info" slim>
								Saved in Sessions only. Add Slack, Telegram, Teams, or Discord for push delivery.
								<template #trailingContent>
									<N8nButton size="xsmall" variant="outline">Add channel</N8nButton>
								</template>
							</N8nCallout>
						</div>
					</N8nChatMessage>

					<N8nChatMessage v-else role="assistant">
						<div style="display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--border-color); border-radius: var(--radius--md); background: var(--color--background--light-3);">
							<div style="display: flex; align-items: center; gap: 8px;">
								<N8nText bold>Morning News Brief</N8nText>
								<N8nBadge theme="warning" size="xsmall">Draft</N8nBadge>
							</div>
							<div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; padding: 8px; border-radius: var(--radius--sm); background: var(--color--background--light-2);">
								<div><N8nText size="xsmall" color="text-light">Schedule</N8nText><br /><N8nText size="small" bold>Daily · 09:00</N8nText></div>
								<div><N8nText size="xsmall" color="text-light">Model</N8nText><br /><N8nText size="small" bold>gpt-6.1-terra</N8nText></div>
								<div><N8nText size="xsmall" color="text-light">Tools</N8nText><br /><N8nText size="small" bold>Web search, Memory</N8nText></div>
								<div><N8nText size="xsmall" color="text-light">Delivery</N8nText><br /><N8nText size="small" bold>Sessions · n8n Chat</N8nText></div>
							</div>
							<div style="display: flex; flex-direction: column; gap: 4px; font-size: 12px;">
								<div style="display: flex; align-items: baseline; gap: 6px;"><N8nBadge theme="secondary" size="xsmall">Updated</N8nBadge> <strong>Instructions:</strong> Good-news filter + reputable sources</div>
								<div style="display: flex; align-items: baseline; gap: 6px;"><N8nBadge theme="secondary" size="xsmall">Renamed</N8nBadge> <strong>Daily task:</strong> "Morning good news brief"</div>
							</div>
							<hr style="border: none; border-top: 1px solid var(--border-color); margin: 0;" />
							<div style="display: flex; flex-direction: column; gap: 6px;">
								<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
									<N8nText size="small">Publish to start schedule & n8n Chat</N8nText>
									<N8nButton size="xsmall" variant="solid">Publish</N8nButton>
								</div>
								<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
									<N8nText size="small">Add Slack / Telegram for morning push</N8nText>
									<N8nButton size="xsmall" variant="outline">Add channel</N8nButton>
								</div>
								<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
									<N8nText size="small">Try it out right now</N8nText>
									<N8nButton size="xsmall" variant="outline">Open Test</N8nButton>
								</div>
							</div>
						</div>
					</N8nChatMessage>
				</div>
			</div>
		</div>
	`,
});
