import type { Locator, Page } from '@playwright/test';

import { BasePage } from './BasePage';
import { ChatHubProviderSettingsModal } from './components/ChatHubProviderSettingsModal';
import { CredentialModal } from './components/CredentialModal';

export class ChatHubSettingsPage extends BasePage {
	async goto() {
		await this.page.goto('/settings/chat');
	}

	readonly providerModal = new ChatHubProviderSettingsModal(
		this.page.getByTestId('chatProviderSettingsModal-modal'),
	);
	readonly credentialModal = CredentialModal.fromPage(this.page);

	constructor(page: Page) {
		super(page);
	}

	getProvidersTable(): Locator {
		return this.page.getByTestId('chat-providers-table');
	}

	getProviderRow(providerName: string): Locator {
		return this.getProvidersTable().getByRole('row').filter({ hasText: providerName });
	}

	getProviderActions(providerName: string): Locator {
		return this.getProviderRow(providerName)
			.locator('.action-dropdown-container')
			.getByRole('button');
	}
}
