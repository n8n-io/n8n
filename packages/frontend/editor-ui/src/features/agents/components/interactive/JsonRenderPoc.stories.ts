import type { Meta, StoryFn } from '@storybook/vue3-vite';
import { onBeforeUnmount, provide, ref } from 'vue';
import { N8nButton, N8nChatMessage, N8nText } from '@n8n/design-system';

import ChatMarkdown from '@/features/ai/shared/components/ChatMarkdown/ChatMarkdown.vue';
import {
	GEN_UI_SEND_MESSAGE_KEY,
	type GenUiOpenResourceParams,
} from '@/features/ai/shared/genUi/genUiCatalog';
import JsonRenderBlock from '@/features/ai/shared/genUi/JsonRenderBlock.vue';

const AGENT_SUMMARY_SPEC = [
	'{"op":"add","path":"/root","value":"card"}',
	'{"op":"add","path":"/state","value":{"tab":"changes"}}',
	'{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Morning News Brief — Updated","subtitle":"Curates up to 5 positive stories daily at 09:00"},"children":["tabs","callout","actions"]}}',
	'{"op":"add","path":"/elements/tabs","value":{"type":"Tabs","props":{"tabs":[{"value":"changes","label":"What changed"},{"value":"setup","label":"Current setup"}],"value":{"$bindState":"/tab"}},"children":["tab-changes","tab-setup"]}}',
	'{"op":"add","path":"/elements/tab-changes","value":{"type":"Stack","props":{"direction":"vertical","gap":"sm"},"visible":{"$state":"/tab","eq":"changes"},"children":["changes-table","diff-details"]}}',
	'{"op":"add","path":"/elements/changes-table","value":{"type":"Table","props":{"columns":["Area","State","Details"],"rows":[["Instructions",{"badge":"Updated","tone":"primary"},"Excludes conflict, crime, politics & downturns"],["Daily task",{"badge":"Renamed","tone":"info"},"Morning good news brief · 09:00"],["Delivery",{"badge":"Sessions only","tone":"neutral"},"Add Slack or Telegram for push delivery"]]},"children":[]}}',
	'{"op":"add","path":"/elements/diff-details","value":{"type":"Collapsible","props":{"title":"Instruction rules applied (3)","defaultOpen":false},"children":["diff-kv"]}}',
	'{"op":"add","path":"/elements/diff-kv","value":{"type":"KeyValueList","props":{"items":[{"label":"Topics excluded","value":"Conflict, crime, disasters, politics, scandals"},{"label":"Sources","value":"Reputable news outlets with direct links"},{"label":"Item limit","value":"Up to 5 stories (lists fewer rather than padding)"}]},"children":[]}}',
	'{"op":"add","path":"/elements/tab-setup","value":{"type":"KeyValueList","props":{"items":[{"label":"Model","value":"OpenAI (`gpt-6.1-terra`)"},{"label":"Tools","value":"Web search · Memory"},{"label":"Channel","value":"n8n Chat (draft)"}]},"visible":{"$state":"/tab","eq":"setup"},"children":[]}}',
	'{"op":"add","path":"/elements/callout","value":{"type":"Callout","props":{"theme":"warning","title":"Not published yet","text":"The daily task only starts and n8n Chat only replies after you publish."},"children":[]}}',
	'{"op":"add","path":"/elements/actions","value":{"type":"Stack","props":{"direction":"horizontal","gap":"xs"},"children":["btn-publish","btn-test","btn-channel"]}}',
	'{"op":"add","path":"/elements/btn-publish","value":{"type":"Button","props":{"label":"Publish agent","variant":"primary"},"on":{"press":{"action":"sendMessage","params":{"text":"Publish the Morning News Brief agent"}}},"children":[]}}',
	'{"op":"add","path":"/elements/btn-test","value":{"type":"Button","props":{"label":"Try in Test"},"on":{"press":{"action":"openResource","params":{"resourceType":"agent","resourceId":"agent-news-1","projectId":"proj-1"}}},"children":[]}}',
	'{"op":"add","path":"/elements/btn-channel","value":{"type":"Button","props":{"label":"Add Slack / Telegram"},"on":{"press":{"action":"sendMessage","params":{"text":"Connect Slack or Telegram for daily push delivery"}}},"children":[]}}',
].join('\n');

const EXECUTION_DIAGNOSTICS_SPEC = [
	'{"op":"add","path":"/root","value":"card"}',
	'{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Invoice Sync — Last 24 hours","subtitle":"Workflow health & failure breakdown"},"children":["metrics","error-callout","payload-panel","actions"]}}',
	'{"op":"add","path":"/elements/metrics","value":{"type":"Grid","props":{"columns":3,"gap":"xs"},"children":["m-runs","m-fail","m-p95"]}}',
	'{"op":"add","path":"/elements/m-runs","value":{"type":"Metric","props":{"label":"Executions","value":"142","detail":"24h"},"children":[]}}',
	'{"op":"add","path":"/elements/m-fail","value":{"type":"Metric","props":{"label":"Failures","value":"7","detail":"4.9%","tone":"danger"},"children":[]}}',
	'{"op":"add","path":"/elements/m-p95","value":{"type":"Metric","props":{"label":"p95 duration","value":"1.8s","detail":"Healthy","tone":"success"},"children":[]}}',
	'{"op":"add","path":"/elements/error-callout","value":{"type":"Callout","props":{"theme":"danger","title":"HTTP Request node: 429 Too Many Requests","text":"All 7 failures hit the Stripe API rate limit between 08:00 and 08:05 UTC."},"children":[]}}',
	'{"op":"add","path":"/elements/payload-panel","value":{"type":"Collapsible","props":{"title":"Inspect failing response (Execution #8412)","defaultOpen":false},"children":["err-code"]}}',
	'{"op":"add","path":"/elements/err-code","value":{"type":"CodeBlock","props":{"language":"json","code":"{\\n  \\"statusCode\\": 429,\\n  \\"error\\": \\"rate_limit\\",\\n  \\"retryAfterSeconds\\": 12\\n}"},"children":[]}}',
	'{"op":"add","path":"/elements/actions","value":{"type":"Stack","props":{"direction":"horizontal","gap":"xs"},"children":["btn-fix","btn-open","btn-copy"]}}',
	'{"op":"add","path":"/elements/btn-fix","value":{"type":"Button","props":{"label":"Add retry with backoff","variant":"primary"},"on":{"press":{"action":"sendMessage","params":{"text":"Add retry on fail with exponential backoff to the HTTP Request node in Invoice Sync"}}},"children":[]}}',
	'{"op":"add","path":"/elements/btn-open","value":{"type":"Button","props":{"label":"Open workflow"},"on":{"press":{"action":"openResource","params":{"resourceType":"workflow","resourceId":"wf-invoice-sync"}}},"children":[]}}',
	'{"op":"add","path":"/elements/btn-copy","value":{"type":"Button","props":{"label":"Copy execution ID"},"on":{"press":{"action":"copyText","params":{"text":"8412"}}},"children":[]}}',
].join('\n');

const INTERACTIVE_TRIAGE_SPEC = [
	'{"op":"add","path":"/root","value":"card"}',
	'{"op":"add","path":"/state","value":{"channel":"slack","cadence":"daily","slackTarget":"#general"}}',
	'{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Configure digest delivery","subtitle":"Pick options below and submit once"},"children":["channel-radio","slack-select","cadence-select","divider","submit-row"]}}',
	'{"op":"add","path":"/elements/channel-radio","value":{"type":"RadioGroup","props":{"label":"Delivery channel","value":{"$bindState":"/channel"},"options":[{"value":"slack","label":"Slack","description":"Post to a channel every morning"},{"value":"email","label":"Email","description":"Send an HTML digest via Gmail"},{"value":"sessions","label":"n8n Sessions only","description":"Save runs inside n8n with no push notification"}]},"children":[]}}',
	'{"op":"add","path":"/elements/slack-select","value":{"type":"Select","props":{"label":"Slack channel","value":{"$bindState":"/slackTarget"},"options":[{"value":"#general","label":"#general"},{"value":"#team-updates","label":"#team-updates"},{"value":"#morning-brief","label":"#morning-brief"}]},"visible":{"$state":"/channel","eq":"slack"},"children":[]}}',
	'{"op":"add","path":"/elements/cadence-select","value":{"type":"Select","props":{"label":"Schedule","value":{"$bindState":"/cadence"},"options":[{"value":"daily","label":"Every day at 09:00"},{"value":"weekdays","label":"Weekdays at 09:00"},{"value":"weekly","label":"Mondays at 09:00"}]},"children":[]}}',
	'{"op":"add","path":"/elements/divider","value":{"type":"Divider","props":{},"children":[]}}',
	'{"op":"add","path":"/elements/submit-row","value":{"type":"Stack","props":{"direction":"horizontal","justify":"between","align":"center"},"children":["summary-hint","btn-apply"]}}',
	`{"op":"add","path":"/elements/summary-hint","value":{"type":"Text","props":{"variant":"caption","text":{"$template":"Channel: ${'$'}{/channel} · Schedule: ${'$'}{/cadence}"}},"children":[]}}`,
	`{"op":"add","path":"/elements/btn-apply","value":{"type":"Button","props":{"label":"Apply setup","variant":"primary"},"on":{"press":{"action":"sendMessage","params":{"text":{"$template":"Deliver the digest via ${'$'}{/channel} (${'$'}{/slackTarget}) on a ${'$'}{/cadence} schedule."}}}},"children":[]}}`,
].join('\n');

const meta: Meta = {
	title: 'Areas/Assistant/JsonRenderPOC',
	parameters: {
		layout: 'padded',
	},
};

export default meta;

function createChatStory(spec: string): StoryFn {
	return () => ({
		components: { JsonRenderBlock, N8nChatMessage, N8nText },
		setup() {
			const lastEvent = ref<string | null>(null);

			function onSendMessage(text: string) {
				lastEvent.value = `sendMessage → "${text}"`;
			}

			function onOpenResource(params: GenUiOpenResourceParams) {
				lastEvent.value = `openResource → ${JSON.stringify(params)}`;
			}

			return { spec, lastEvent, onSendMessage, onOpenResource };
		},
		template: `
			<div style="max-width: 640px; display: flex; flex-direction: column; gap: 12px;">
				<N8nChatMessage role="assistant">
					<JsonRenderBlock
						:source="spec"
						:on-send-message="onSendMessage"
						:on-open-resource="onOpenResource"
					/>
				</N8nChatMessage>
				<N8nText v-if="lastEvent" step="xs" color="text-light">
					Last action: {{ lastEvent }}
				</N8nText>
			</div>
		`,
	});
}

export const AgentUpdateSummary = createChatStory(AGENT_SUMMARY_SPEC);

export const ExecutionDiagnostics = createChatStory(EXECUTION_DIAGNOSTICS_SPEC);

export const InteractiveDeliverySetup = createChatStory(INTERACTIVE_TRIAGE_SPEC);

export const ProgressiveStreamingDemo: StoryFn = () => ({
	components: { JsonRenderBlock, N8nButton, N8nChatMessage, N8nText },
	setup() {
		const lines = EXECUTION_DIAGNOSTICS_SPEC.split('\n');
		const visibleLines = ref(0);
		const streaming = ref(false);
		const streamedSource = ref('');
		let timer: ReturnType<typeof setInterval> | undefined;

		function startStream() {
			if (timer) clearInterval(timer);
			visibleLines.value = 0;
			streamedSource.value = '';
			streaming.value = true;

			timer = setInterval(() => {
				visibleLines.value += 1;
				streamedSource.value = `${lines.slice(0, visibleLines.value).join('\n')}\n`;

				if (visibleLines.value >= lines.length) {
					if (timer) clearInterval(timer);
					timer = undefined;
					streaming.value = false;
				}
			}, 180);
		}

		startStream();

		onBeforeUnmount(() => {
			if (timer) clearInterval(timer);
		});

		return { streamedSource, streaming, visibleLines, totalLines: lines.length, startStream };
	},
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 12px;">
			<div style="display: flex; align-items: center; gap: 12px;">
				<N8nButton size="small" variant="outline" @click="startStream">
					Replay stream
				</N8nButton>
				<N8nText step="xs" color="text-light">
					{{ streaming ? 'Streaming' : 'Done' }} ({{ visibleLines }} / {{ totalLines }} patches)
				</N8nText>
			</div>
			<N8nChatMessage role="assistant">
				<JsonRenderBlock :source="streamedSource" :streaming="streaming" />
			</N8nChatMessage>
		</div>
	`,
});

export const InlineMarkdownWithSpec: StoryFn = () => ({
	components: { ChatMarkdown, N8nChatMessage, N8nText },
	setup() {
		const lastMessage = ref<string | null>(null);
		provide(GEN_UI_SEND_MESSAGE_KEY, (text: string) => {
			lastMessage.value = text;
		});

		const markdown = [
			'Done — I updated **Morning News Brief** with your new topic filter and schedule.',
			'',
			'```spec',
			AGENT_SUMMARY_SPEC,
			'```',
			'',
			'Let me know if you want to adjust the timezone before publishing.',
		].join('\n');

		return { markdown, lastMessage };
	},
	template: `
		<div style="max-width: 640px; display: flex; flex-direction: column; gap: 12px;">
			<N8nChatMessage role="assistant">
				<ChatMarkdown :content="markdown" />
			</N8nChatMessage>
			<N8nText v-if="lastMessage" step="xs" color="text-light">
				Sent to chat: "{{ lastMessage }}"
			</N8nText>
		</div>
	`,
});
