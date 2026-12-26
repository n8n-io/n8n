import { TextDraftPort, type TextDraftResult } from '@n8n/backend-module-mcp-servers';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

/**
 * Text drafts of custom MCP servers. The instance AI module registers the provider that writes
 * them when it starts. Without a provider, no draft is available.
 */
@Service()
export class TextDraftAdapter extends TextDraftPort {
	private provider?: TextDraftPort;

	registerProvider(provider: TextDraftPort): void {
		this.provider = provider;
	}

	async isAvailable(user: User): Promise<boolean> {
		return (await this.provider?.isAvailable(user)) ?? false;
	}

	async draft(user: User, prompt: string): Promise<TextDraftResult> {
		return (await this.provider?.draft(user, prompt)) ?? { status: 'not_available' };
	}
}
