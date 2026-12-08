import type { Locator } from '@playwright/test';

export class AgentChatMessages {
	constructor(private readonly root: Locator) {}

	getUserMessageText(text: string): Locator {
		return this.root.getByText(text, { exact: true });
	}

	getToolCallsToggle(label: string | RegExp): Locator {
		return this.root.getByTestId('agent-chat-activity').getByRole('button', { name: label });
	}

	getToolCallsToggleLabel(label: string): Locator {
		return this.getToolCallsToggle(label).getByText(label, { exact: true });
	}

	getToolCallStepLabel(label: string): Locator {
		return this.root
			.getByTestId('ai-activity-tool')
			.getByRole('button', { name: label })
			.getByText(label, { exact: true });
	}

	getTaskSummary(): Locator {
		return this.root.locator('[data-testid="agent-chat-task-summary"]');
	}

	getTaskSummaryReplyText(text: string): Locator {
		return this.getTaskSummary().locator('.n8n-markdown').getByText(text, { exact: true });
	}

	getAssistantReplyText(text: string): Locator {
		return this.root.locator('.n8n-markdown').getByText(text, { exact: true });
	}
}
