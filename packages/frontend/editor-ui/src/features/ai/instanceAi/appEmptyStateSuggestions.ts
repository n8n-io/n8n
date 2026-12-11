import type { InstanceAiEmptyStateSuggestion } from './emptyStateSuggestions';

export const INSTANCE_AI_APP_SUGGESTIONS_VERSION = 'apps-v1';

export const INSTANCE_AI_APP_SUGGESTIONS: readonly InstanceAiEmptyStateSuggestion[] = [
	{
		type: 'prompt',
		id: 'app-dashboard',
		icon: 'app-window',
		labelKey: 'apps.assistant.empty.suggestions.dashboard.label',
		promptKey: 'apps.assistant.empty.suggestions.dashboard.prompt',
	},
	{
		type: 'prompt',
		id: 'app-lead-form',
		icon: 'app-window',
		labelKey: 'apps.assistant.empty.suggestions.leadForm.label',
		promptKey: 'apps.assistant.empty.suggestions.leadForm.prompt',
	},
	{
		type: 'prompt',
		id: 'app-agent-chat',
		icon: 'app-window',
		labelKey: 'apps.assistant.empty.suggestions.agentChat.label',
		promptKey: 'apps.assistant.empty.suggestions.agentChat.prompt',
	},
	{
		type: 'prompt',
		id: 'app-unpaid-invoices',
		icon: 'app-window',
		labelKey: 'apps.assistant.empty.suggestions.unpaidInvoices.label',
		promptKey: 'apps.assistant.empty.suggestions.unpaidInvoices.prompt',
	},
	{
		type: 'prompt',
		id: 'app-workflow-monitoring',
		icon: 'app-window',
		labelKey: 'apps.assistant.empty.suggestions.workflowMonitoring.label',
		promptKey: 'apps.assistant.empty.suggestions.workflowMonitoring.prompt',
	},
];
