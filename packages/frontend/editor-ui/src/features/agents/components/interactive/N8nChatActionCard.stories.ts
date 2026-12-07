import type { Meta, StoryFn } from '@storybook/vue3-vite';
import { computed, ref } from 'vue';
import { N8nButton, N8nChatMessage, N8nText } from '@n8n/design-system';
import type {
	N8nChatInteractionInput,
	N8nChatResumeValue,
} from '@/features/ai/shared/agentsChat/n8nChatInteraction';

import N8nChatActionCard from './N8nChatActionCard.vue';

/** Inline SVG data URI so image block previews work offline without external network calls. */
const SAMPLE_CHART_IMAGE = `data:image/svg+xml;utf8,${encodeURIComponent(
	`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="140" viewBox="0 0 420 140">
		<rect width="420" height="140" rx="8" fill="#1f2937"/>
		<text x="16" y="26" fill="#f9fafb" font-family="sans-serif" font-size="13" font-weight="600">Weekly Executions (Last 7 Days)</text>
		<rect x="24" y="84" width="36" height="36" rx="4" fill="#ff6d5a" opacity="0.7"/>
		<rect x="78" y="66" width="36" height="54" rx="4" fill="#ff6d5a" opacity="0.8"/>
		<rect x="132" y="74" width="36" height="46" rx="4" fill="#ff6d5a" opacity="0.75"/>
		<rect x="186" y="48" width="36" height="72" rx="4" fill="#ff6d5a" opacity="0.9"/>
		<rect x="240" y="56" width="36" height="64" rx="4" fill="#ff6d5a" opacity="0.85"/>
		<rect x="294" y="38" width="36" height="82" rx="4" fill="#ff6d5a"/>
		<rect x="348" y="44" width="36" height="76" rx="4" fill="#ff6d5a" opacity="0.95"/>
	</svg>`,
)}`;

const SAMPLE_PREVIEW_IMAGE = `data:image/svg+xml;utf8,${encodeURIComponent(
	`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="110" viewBox="0 0 320 110">
		<defs>
			<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
				<stop offset="0%" stop-color="#ff6d5a"/>
				<stop offset="100%" stop-color="#6c5ce7"/>
			</linearGradient>
		</defs>
		<rect width="320" height="110" rx="8" fill="url(#g)"/>
		<text x="160" y="60" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="15" font-weight="600">Sample Image Block</text>
	</svg>`,
)}`;

const KITCHEN_SINK_INPUT: N8nChatInteractionInput = {
	text: 'Fallback summary for platforms without card support',
	card: {
		title: 'Release v2.14.0 — Ready to Ship',
		message: 'Review the release summary below and choose how to proceed.',
		components: [
			{
				type: 'fields',
				fields: [
					{ label: 'Environment', value: 'Production (eu-west-1)' },
					{ label: 'Commit', value: 'a4f9c21 (42 files changed)' },
					{ label: 'Test Suite', value: '1,284 passed · 0 failed' },
				],
			},
			{ type: 'divider' },
			{
				type: 'section',
				text: 'Canary traffic has been running at 10% for 45 minutes with no elevated error rate.',
				button: {
					label: 'Inspect canary logs',
					value: 'inspect_canary',
					style: 'default',
				},
			},
			{
				type: 'image',
				url: SAMPLE_CHART_IMAGE,
				alt: 'Weekly executions bar chart',
			},
			{ type: 'divider' },
			{
				type: 'select',
				id: 'rollout_window',
				label: 'Rollout window',
				placeholder: 'Choose a rollout window...',
				options: [
					{ label: 'Immediate (now)', value: 'now' },
					{ label: 'Off-peak (02:00 UTC)', value: 'off_peak' },
					{ label: 'Next business day', value: 'next_day' },
				],
			},
			{
				type: 'radio_select',
				id: 'notification_scope',
				label: 'Notify channels',
				options: [
					{
						label: 'Engineering only',
						value: 'eng',
						description: 'Posts release notes to #eng-releases',
					},
					{
						label: 'Company-wide',
						value: 'all',
						description: 'Posts to #announcements and updates the changelog',
					},
					{
						label: 'Silent deploy',
						value: 'none',
						description: 'Skip notifications for this patch',
					},
				],
			},
			{ type: 'divider' },
			{ type: 'button', label: 'Approve & Deploy', value: 'approve', style: 'primary' },
			{ type: 'button', label: 'Hold for Review', value: 'hold', style: 'default' },
			{ type: 'button', label: 'Abort Release', value: 'abort', style: 'danger' },
		],
	},
};

interface ShowcaseItem {
	id: string;
	title: string;
	description: string;
	input: N8nChatInteractionInput;
	chatContext?: string;
}

const INDIVIDUAL_BLOCK_ITEMS: ShowcaseItem[] = [
	{
		id: 'section-text',
		title: '1. section (text only)',
		description: 'Plain text block inside a card. Does not suspend the agent.',
		input: {
			card: {
				title: 'Section Block',
				components: [
					{
						type: 'section',
						text: 'All 3 downstream workflows completed cleanly. No retries were needed.',
					},
				],
			},
		},
	},
	{
		id: 'section-button',
		title: '2. section (with accessory button)',
		description: 'Text paired with an inline action button. Clicking resumes with type: "button".',
		input: {
			card: {
				title: 'Section + Accessory Button',
				components: [
					{
						type: 'section',
						text: 'Draft PR #4821 is ready with 2 unit tests added.',
						button: {
							label: 'Run CI checks',
							value: 'run_ci_4821',
							style: 'primary',
						},
					},
				],
			},
		},
	},
	{
		id: 'fields',
		title: '3. fields',
		description: 'Key/value metadata rows (accepts either fields or items).',
		input: {
			card: {
				title: 'Fields Block',
				components: [
					{
						type: 'fields',
						fields: [
							{ label: 'Customer', value: 'Acme Corp' },
							{ label: 'Priority', value: 'High (SLA 2h)' },
							{ label: 'Owner', value: 'Support Tier 2' },
						],
					},
				],
			},
		},
	},
	{
		id: 'image',
		title: '4. image',
		description: 'Renders an image URL (or data URI) with alt text, constrained to card width.',
		input: {
			card: {
				title: 'Image Block',
				components: [
					{
						type: 'image',
						url: SAMPLE_PREVIEW_IMAGE,
						alt: 'Sample preview banner',
					},
				],
			},
		},
	},
	{
		id: 'divider',
		title: '5. divider',
		description: 'Horizontal rule separating logical groups inside a card.',
		input: {
			card: {
				title: 'Divider Block',
				components: [
					{ type: 'section', text: 'Content above the divider.' },
					{ type: 'divider' },
					{ type: 'section', text: 'Content below the divider.' },
				],
			},
		},
	},
	{
		id: 'button-row',
		title: '6. button (consecutive buttons auto-group into a row)',
		description:
			'Supports primary, default, and danger styles. Adjacent buttons wrap horizontally.',
		input: {
			card: {
				title: 'Button Row',
				message: 'Choose an action:',
				components: [
					{ type: 'button', label: 'Confirm', value: 'confirm', style: 'primary' },
					{ type: 'button', label: 'Edit Draft', value: 'edit', style: 'default' },
					{ type: 'button', label: 'Discard', value: 'discard', style: 'danger' },
				],
			},
		},
	},
	{
		id: 'select',
		title: '7. select',
		description: 'Dropdown menu for picking one option from a list.',
		input: {
			card: {
				title: 'Select Block',
				components: [
					{
						type: 'select',
						id: 'target_env',
						label: 'Target environment',
						placeholder: 'Select environment...',
						options: [
							{ label: 'Development', value: 'dev' },
							{ label: 'Staging', value: 'staging' },
							{ label: 'Production', value: 'prod' },
						],
					},
				],
			},
		},
	},
	{
		id: 'radio-select',
		title: '8. radio_select',
		description: 'Radio group where each option can include a helper description.',
		input: {
			card: {
				title: 'Radio Select Block',
				components: [
					{
						type: 'radio_select',
						id: 'sync_mode',
						label: 'Sync strategy',
						options: [
							{
								label: 'Incremental',
								value: 'incremental',
								description: 'Only fetch records modified since the last run.',
							},
							{
								label: 'Full refresh',
								value: 'full',
								description: 'Replace the destination table completely.',
							},
						],
					},
				],
			},
		},
	},
];

const REAL_WORLD_ITEMS: ShowcaseItem[] = [
	{
		id: 'approval-gate',
		title: 'Approval / Confirmation Gate',
		description: 'Pause before a destructive or external side effect and ask the user to approve.',
		chatContext: 'I prepared the refund in Stripe. Please confirm before I process it:',
		input: {
			card: {
				title: 'Confirm Customer Refund',
				message: 'This action immediately issues a refund to the original payment method.',
				components: [
					{
						type: 'fields',
						fields: [
							{ label: 'Invoice', value: 'INV-2026-0891' },
							{ label: 'Amount', value: '$249.00 USD' },
							{ label: 'Reason', value: 'Duplicate charge' },
						],
					},
					{ type: 'divider' },
					{ type: 'button', label: 'Issue Refund', value: 'approve_refund', style: 'danger' },
					{ type: 'button', label: 'Cancel', value: 'cancel_refund', style: 'default' },
				],
			},
		},
	},
	{
		id: 'triage-routing',
		title: 'Ticket Triage & Team Routing',
		description: 'Combine metadata fields with a dropdown selector for structured routing.',
		chatContext: 'A new escalated ticket arrived without a team owner:',
		input: {
			card: {
				title: 'Escalated Ticket #9412',
				components: [
					{
						type: 'fields',
						fields: [
							{ label: 'Reporter', value: 'ops@example.com' },
							{ label: 'Severity', value: 'P1 — Production' },
							{ label: 'Category', value: 'Webhook delivery latency' },
						],
					},
					{
						type: 'section',
						text: 'Summary: Webhook callbacks are timing out after 10s for EU region customers.',
					},
					{ type: 'divider' },
					{
						type: 'select',
						id: 'team_route',
						label: 'Assign to team',
						placeholder: 'Pick an on-call team...',
						options: [
							{ label: 'Core Runtime', value: 'core_runtime' },
							{ label: 'Cloud Infrastructure', value: 'cloud_infra' },
							{ label: 'Integrations', value: 'integrations' },
						],
					},
				],
			},
		},
	},
	{
		id: 'actionable-list',
		title: 'Actionable List (Sections + Accessory Buttons)',
		description: 'Let the user pick one record from search results using per-section buttons.',
		chatContext: 'I found 3 matching CRM deals. Which one should I update?',
		input: {
			card: {
				title: 'Matching Deals',
				components: [
					{
						type: 'section',
						text: 'Northwind Traders — $48,000 · Stage: Negotiation',
						button: { label: 'Select deal', value: 'deal_101', style: 'default' },
					},
					{ type: 'divider' },
					{
						type: 'section',
						text: 'Globex Renewal — $120,000 · Stage: Proposal Sent',
						button: { label: 'Select deal', value: 'deal_204', style: 'default' },
					},
					{ type: 'divider' },
					{
						type: 'section',
						text: 'Initech Expansion — $32,500 · Stage: Discovery',
						button: { label: 'Select deal', value: 'deal_309', style: 'default' },
					},
				],
			},
		},
	},
	{
		id: 'display-only-report',
		title: 'Display-Only Summary Card (Non-Suspending)',
		description:
			'Cards without buttons/selects stay rendered in the conversation as rich summaries.',
		chatContext: 'Here is your weekly automation digest:',
		input: {
			card: {
				title: 'Weekly Automation Digest',
				components: [
					{
						type: 'fields',
						fields: [
							{ label: 'Total runs', value: '14,820 (+12% WoW)' },
							{ label: 'Success rate', value: '99.4%' },
							{ label: 'Top workflow', value: 'Lead Enrichment Pipeline' },
						],
					},
					{
						type: 'image',
						url: SAMPLE_CHART_IMAGE,
						alt: 'Weekly execution trend chart',
					},
					{
						type: 'section',
						text: 'No action needed — all scheduled workflows are within normal latency bounds.',
					},
				],
			},
		},
	},
	{
		id: 'fallback-summary',
		title: 'Fallback Summary (No Title or Message)',
		description: 'When card.title and card.message are omitted, input.text is shown as the header.',
		input: {
			text: 'Quick confirmation needed before continuing',
			card: {
				components: [
					{ type: 'button', label: 'Continue', value: 'continue', style: 'primary' },
					{ type: 'button', label: 'Stop', value: 'stop', style: 'default' },
				],
			},
		},
	},
];

const meta: Meta<typeof N8nChatActionCard> = {
	title: 'Areas/Agents/RichCardBlocks',
	component: N8nChatActionCard,
	parameters: {
		docs: {
			description: {
				component:
					'Interactive showcase of the Slack-Blocks-style Rich Card UI (`N8nChatActionCard`) that agents can render inside Agent Preview Chat and n8n Chat via `n8n_chat_action` (`richCardSchema` in `@n8n/api-types`).',
			},
		},
	},
};

export default meta;

export const KitchenSink: StoryFn = () => ({
	components: { N8nButton, N8nChatActionCard, N8nChatMessage, N8nText },
	setup() {
		const resolved = ref<N8nChatResumeValue | undefined>(undefined);
		const showJson = ref(false);

		function onSubmit(value: N8nChatResumeValue) {
			resolved.value = value;
		}

		function reset() {
			resolved.value = undefined;
		}

		return {
			input: KITCHEN_SINK_INPUT,
			resolved,
			showJson,
			jsonText: JSON.stringify(KITCHEN_SINK_INPUT, null, 2),
			onSubmit,
			reset,
		};
	},
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 16px;">
			<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
				<N8nText size="small" color="text-light">
					All 7 rich-card block types in one interactive card. Click any control to see the resume payload.
				</N8nText>
				<div style="display: flex; gap: 8px;">
					<N8nButton size="xsmall" variant="outline" @click="showJson = !showJson">
						{{ showJson ? 'Hide JSON' : 'Show JSON' }}
					</N8nButton>
					<N8nButton v-if="resolved" size="xsmall" variant="outline" @click="reset">
						Reset
					</N8nButton>
				</div>
			</div>

			<N8nChatMessage role="assistant">
				<p style="margin: 0 0 8px 0;">I've prepared the release checklist. How would you like to proceed?</p>
				<N8nChatActionCard
					:input="input"
					:resolved-value="resolved"
					:disabled="Boolean(resolved)"
					@submit="onSubmit"
				/>
			</N8nChatMessage>

			<div
				v-if="resolved"
				style="padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--color--background--light-3);"
			>
				<N8nText size="small" bold>Emitted resumeData (sent back to agent):</N8nText>
				<pre style="margin: 6px 0 0; font-size: 12px; overflow-x: auto;">{{ JSON.stringify(resolved, null, 2) }}</pre>
			</div>

			<pre
				v-if="showJson"
				style="margin: 0; padding: 12px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 12px; overflow-x: auto; max-height: 360px;"
			>{{ jsonText }}</pre>
		</div>
	`,
});

export const IndividualBlocks: StoryFn = () => ({
	components: { N8nButton, N8nChatActionCard, N8nText },
	setup() {
		const resolvedById = ref<Record<string, N8nChatResumeValue | undefined>>({});

		function onSubmit(id: string, value: N8nChatResumeValue) {
			resolvedById.value = { ...resolvedById.value, [id]: value };
		}

		function reset(id: string) {
			const next = { ...resolvedById.value };
			delete next[id];
			resolvedById.value = next;
		}

		function formatJson(input: N8nChatInteractionInput) {
			return JSON.stringify(input.card.components, null, 2);
		}

		return {
			items: INDIVIDUAL_BLOCK_ITEMS,
			resolvedById,
			onSubmit,
			reset,
			formatJson,
		};
	},
	template: `
		<div style="max-width: 960px; display: flex; flex-direction: column; gap: 24px;">
			<div
				v-for="item in items"
				:key="item.id"
				style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; padding-bottom: 20px; border-bottom: 1px solid var(--border-color);"
			>
				<div style="display: flex; flex-direction: column; gap: 8px;">
					<div style="display: flex; align-items: center; justify-content: space-between;">
						<N8nText bold>{{ item.title }}</N8nText>
						<N8nButton
							v-if="resolvedById[item.id]"
							size="xsmall"
							variant="outline"
							@click="reset(item.id)"
						>
							Reset
						</N8nButton>
					</div>
					<N8nText size="small" color="text-light">{{ item.description }}</N8nText>
					<N8nChatActionCard
						:input="item.input"
						:resolved-value="resolvedById[item.id]"
						:disabled="Boolean(resolvedById[item.id])"
						@submit="onSubmit(item.id, $event)"
					/>
					<N8nText v-if="resolvedById[item.id]" size="xsmall" color="text-light">
						Resume payload: <code>{{ JSON.stringify(resolvedById[item.id]) }}</code>
					</N8nText>
				</div>
				<pre style="margin: 0; padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); font-size: 11px; overflow: auto; align-self: start;">{{ formatJson(item.input) }}</pre>
			</div>
		</div>
	`,
});

export const RealWorldExamples: StoryFn = () => ({
	components: { N8nButton, N8nChatActionCard, N8nChatMessage, N8nText },
	setup() {
		const resolvedById = ref<Record<string, N8nChatResumeValue | undefined>>({});

		function onSubmit(id: string, value: N8nChatResumeValue) {
			resolvedById.value = { ...resolvedById.value, [id]: value };
		}

		function reset(id: string) {
			const next = { ...resolvedById.value };
			delete next[id];
			resolvedById.value = next;
		}

		return {
			items: REAL_WORLD_ITEMS,
			resolvedById,
			onSubmit,
			reset,
		};
	},
	template: `
		<div style="max-width: 680px; display: flex; flex-direction: column; gap: 28px;">
			<div
				v-for="item in items"
				:key="item.id"
				style="display: flex; flex-direction: column; gap: 8px; padding-bottom: 20px; border-bottom: 1px solid var(--border-color);"
			>
				<div style="display: flex; align-items: center; justify-content: space-between;">
					<div>
						<N8nText bold>{{ item.title }}</N8nText>
						<br />
						<N8nText size="small" color="text-light">{{ item.description }}</N8nText>
					</div>
					<N8nButton
						v-if="resolvedById[item.id]"
						size="xsmall"
						variant="outline"
						@click="reset(item.id)"
					>
						Reset
					</N8nButton>
				</div>

				<N8nChatMessage role="assistant">
					<p v-if="item.chatContext" style="margin: 0 0 8px 0;">{{ item.chatContext }}</p>
					<N8nChatActionCard
						:input="item.input"
						:resolved-value="resolvedById[item.id]"
						:disabled="Boolean(resolvedById[item.id])"
						@submit="onSubmit(item.id, $event)"
					/>
				</N8nChatMessage>

				<N8nText v-if="resolvedById[item.id]" size="xsmall" color="text-light">
					Emitted resumeData: <code>{{ JSON.stringify(resolvedById[item.id]) }}</code>
				</N8nText>
			</div>
		</div>
	`,
});

export const States: StoryFn = () => ({
	components: { N8nChatActionCard, N8nText },
	setup() {
		const sampleCard: N8nChatInteractionInput = {
			card: {
				title: 'Approve Deployment',
				message: 'Push commit 8f31a9c to staging?',
				components: [
					{
						type: 'radio_select',
						id: 'strategy',
						label: 'Strategy',
						options: [
							{ label: 'Rolling update', value: 'rolling', description: 'Zero-downtime swap' },
							{ label: 'Blue / Green', value: 'blue_green', description: 'Instant rollback ready' },
						],
					},
					{ type: 'button', label: 'Deploy', value: 'deploy', style: 'primary' },
					{ type: 'button', label: 'Cancel', value: 'cancel', style: 'danger' },
				],
			},
		};

		return {
			sampleCard,
			resolvedButton: { type: 'button', value: 'deploy' } satisfies N8nChatResumeValue,
			resolvedRadio: {
				type: 'select',
				id: 'strategy',
				value: 'blue_green',
			} satisfies N8nChatResumeValue,
		};
	},
	template: `
		<div style="max-width: 960px; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px;">
			<div style="display: flex; flex-direction: column; gap: 8px;">
				<N8nText bold>Active (Awaiting Input)</N8nText>
				<N8nChatActionCard :input="sampleCard" />
			</div>

			<div style="display: flex; flex-direction: column; gap: 8px;">
				<N8nText bold>Resolved (Button Selected)</N8nText>
				<N8nChatActionCard :input="sampleCard" :resolved-value="resolvedButton" disabled />
			</div>

			<div style="display: flex; flex-direction: column; gap: 8px;">
				<N8nText bold>Resolved (Radio Selected)</N8nText>
				<N8nChatActionCard :input="sampleCard" :resolved-value="resolvedRadio" disabled />
			</div>

			<div style="display: flex; flex-direction: column; gap: 8px;">
				<N8nText bold>Disabled (Expired Checkpoint)</N8nText>
				<N8nChatActionCard :input="sampleCard" disabled />
			</div>
		</div>
	`,
});

export const Playground: StoryFn = () => ({
	components: { N8nButton, N8nChatActionCard, N8nChatMessage, N8nText },
	setup() {
		const presets = [
			{ label: 'Kitchen Sink', input: KITCHEN_SINK_INPUT },
			...REAL_WORLD_ITEMS.map((item) => ({ label: item.title, input: item.input })),
		];

		const jsonSource = ref(JSON.stringify(REAL_WORLD_ITEMS[0].input, null, 2));
		const resolved = ref<N8nChatResumeValue | undefined>(undefined);

		function isRichCardInput(value: unknown): value is N8nChatInteractionInput {
			if (typeof value !== 'object' || value === null || !('card' in value)) return false;
			const { card } = value;
			return (
				typeof card === 'object' &&
				card !== null &&
				'components' in card &&
				Array.isArray(card.components)
			);
		}

		const parsed = computed<{
			input?: N8nChatInteractionInput;
			error?: string;
		}>(() => {
			try {
				const raw: unknown = JSON.parse(jsonSource.value);
				if (!isRichCardInput(raw)) {
					return { error: 'JSON must have a "card" object with a "components" array.' };
				}
				return { input: raw };
			} catch (error) {
				return { error: error instanceof Error ? error.message : 'Invalid JSON' };
			}
		});

		function applyPreset(input: N8nChatInteractionInput) {
			jsonSource.value = JSON.stringify(input, null, 2);
			resolved.value = undefined;
		}

		function onSubmit(value: N8nChatResumeValue) {
			resolved.value = value;
		}

		function reset() {
			resolved.value = undefined;
		}

		return {
			presets,
			jsonSource,
			parsed,
			resolved,
			applyPreset,
			onSubmit,
			reset,
		};
	},
	template: `
		<div style="max-width: 1040px; display: flex; flex-direction: column; gap: 16px;">
			<div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
				<N8nText size="small" bold>Presets:</N8nText>
				<N8nButton
					v-for="preset in presets"
					:key="preset.label"
					size="xsmall"
					variant="outline"
					@click="applyPreset(preset.input)"
				>
					{{ preset.label }}
				</N8nButton>
			</div>

			<div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px; align-items: start;">
				<div style="display: flex; flex-direction: column; gap: 8px;">
					<N8nText size="small" bold>Rich Card JSON (n8n_chat_action message)</N8nText>
					<textarea
						v-model="jsonSource"
						rows="24"
						spellcheck="false"
						style="width: 100%; font-family: monospace; font-size: 12px; line-height: 1.45; padding: 10px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--color--background--light-3); color: var(--color--text--shade-1); resize: vertical;"
					/>
					<N8nText v-if="parsed.error" size="small" color="danger">
						{{ parsed.error }}
					</N8nText>
				</div>

				<div style="display: flex; flex-direction: column; gap: 12px;">
					<div style="display: flex; align-items: center; justify-content: space-between;">
						<N8nText size="small" bold>Live Preview (inside N8nChatMessage)</N8nText>
						<N8nButton v-if="resolved" size="xsmall" variant="outline" @click="reset">
							Reset interaction
						</N8nButton>
					</div>

					<N8nChatMessage v-if="parsed.input" role="assistant">
						<N8nChatActionCard
							:input="parsed.input"
							:resolved-value="resolved"
							:disabled="Boolean(resolved)"
							@submit="onSubmit"
						/>
					</N8nChatMessage>

					<div
						v-if="resolved"
						style="padding: 10px 12px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--color--background--light-3);"
					>
						<N8nText size="small" bold>Emitted resumeData:</N8nText>
						<pre style="margin: 6px 0 0; font-size: 12px;">{{ JSON.stringify(resolved, null, 2) }}</pre>
					</div>
				</div>
			</div>
		</div>
	`,
});
