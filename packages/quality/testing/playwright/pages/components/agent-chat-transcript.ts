import type { Locator } from '@playwright/test';

export class AgentChatTranscript {
	constructor(private readonly root: Locator) {}

	getMessageText(text: string): Locator {
		return this.root.getByText(text, { exact: true });
	}

	/** Finished work collapses into a "Worked" step. Click it to show the steps. */
	getWorkGroupToggle(): Locator {
		return this.root.getByTestId('ai-activity-work-group').getByRole('button', { name: /^Worked/ });
	}

	getToolStepText(text: RegExp): Locator {
		return this.root.getByTestId('ai-activity-tool').getByText(text);
	}

	getTaskSummaryText(text: string): Locator {
		return this.root
			.locator('[data-testid="agent-chat-task-summary"]')
			.getByText(text, { exact: true });
	}
}
