import { i18n } from '@n8n/i18n';
import type { WorkflowPreviewSuggestion } from '@/experiments/instanceAiWorkflowPreviewSuggestions/suggestions';
import type {
	PreviewWorkflow,
	PreviewWorkflowNode,
} from '@/experiments/instanceAiWorkflowPreviewSuggestions/workflows/types';
import { GMAIL_ICON_SVG } from '@/experiments/instanceAiWorkflowPreviewSuggestions/workflows/process-invoices';
import {
	FIRECRAWL_ICON_PNG,
	GEMINI_ICON_SVG,
} from '@/experiments/instanceAiWorkflowPreviewSuggestions/workflows/schedule-social-posts';
import { SLACK_ICON_SVG } from '@/experiments/instanceAiWorkflowPreviewSuggestions/workflows/score-my-leads';
import braveIcon from '@/features/ai/gateway/assets/service-icons/brave-search.svg?url';

const stepIcons = {
	chat: { icon: { type: 'icon', name: 'message-circle' }, iconColor: 'purple' },
	firecrawl: { icon: { type: 'file', src: FIRECRAWL_ICON_PNG } },
	brave: { icon: { type: 'file', src: braveIcon } },
	table: { icon: { type: 'icon', name: 'table' }, iconColor: 'teal' },
	gmail: { icon: { type: 'file', src: GMAIL_ICON_SVG } },
	llama: { icon: { type: 'icon', name: 'file-text' }, iconColor: 'purple' },
	review: { icon: { type: 'icon', name: 'clipboard-check' }, iconColor: 'blue' },
	slack: { icon: { type: 'file', src: SLACK_ICON_SVG } },
	gemini: { icon: { type: 'file', src: GEMINI_ICON_SVG } },
	approval: { icon: { type: 'file', src: SLACK_ICON_SVG } },
	telegram: { icon: { type: 'icon', name: 'telegram' } },
	agent: { icon: { type: 'icon', name: 'robot-12' }, iconColor: 'purple' },
	sources: { icon: { type: 'icon', name: 'book-open' }, iconColor: 'blue' },
} satisfies Record<string, Pick<PreviewWorkflowNode, 'icon' | 'iconColor'>>;

type StarterPrompt = Omit<WorkflowPreviewSuggestion, 'workflowFile'> & {
	steps: Array<keyof typeof stepIcons>;
};

export const GATEWAY_CREDITS_STARTER_PROMPTS_VERSION = 'v1-gateway-credits-starter-prompts';

const prompts: StarterPrompt[] = [
	{
		type: 'prompt',
		steps: ['chat', 'firecrawl', 'brave', 'table'],
		id: 'gateway-credits-lead-research',
		icon: 'search',
		labelKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.leadResearch.label',
		promptKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.leadResearch.prompt',
	},
	{
		type: 'prompt',
		steps: ['gmail', 'llama', 'review', 'table'],
		id: 'gateway-credits-invoice-intake',
		icon: 'file-text',
		labelKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.invoiceIntake.label',
		promptKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.invoiceIntake.prompt',
	},
	{
		type: 'prompt',
		steps: ['slack', 'brave', 'firecrawl', 'gemini', 'approval'],
		id: 'gateway-credits-social-content',
		icon: 'image',
		labelKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.socialContent.label',
		promptKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.socialContent.prompt',
	},
	{
		type: 'prompt',
		steps: ['telegram', 'agent', 'brave', 'firecrawl', 'sources'],
		id: 'gateway-credits-telegram-assistant',
		icon: 'send',
		labelKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.telegramAssistant.label',
		promptKey: 'experiments.gatewayCreditsAdoptionNudges.starterPrompts.telegramAssistant.prompt',
	},
];

export const GATEWAY_CREDITS_STARTER_PROMPTS: readonly WorkflowPreviewSuggestion[] = prompts.map(
	(prompt) => ({ ...prompt, workflowFile: prompt.id }),
);

export function getGatewayCreditsPreview(id: string): PreviewWorkflow | undefined {
	const prompt = prompts.find((item) => item.id === id);
	if (!prompt) return;

	const nodes = prompt.steps.map((step, index) => ({
		id: step,
		label: i18n.baseText(`experiments.gatewayCreditsAdoptionNudges.preview.${step}`),
		...stepIcons[step],
		position: { x: index * 240, y: 0 },
	}));
	return {
		nodes,
		connections: nodes
			.slice(1)
			.map((node, index) => ({ source: nodes[index].id, target: node.id })),
	};
}
