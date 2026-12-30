import type { TextDraftPort } from '@n8n/backend-module-mcp-servers';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { TextDraftAdapter } from '../text-draft.adapter';

const user = mock<User>({ id: 'user-1' });

describe('TextDraftAdapter', () => {
	it('has no draft available without a provider', async () => {
		const adapter = new TextDraftAdapter();

		await expect(adapter.isAvailable(user)).resolves.toBe(false);
		await expect(adapter.draft(user, 'Write a draft.')).resolves.toEqual({
			status: 'not_available',
		});
	});

	it('gives the answers of the registered provider', async () => {
		const adapter = new TextDraftAdapter();
		const provider = mock<TextDraftPort>();
		provider.isAvailable.mockResolvedValue(true);
		provider.draft.mockResolvedValue({ status: 'drafted', text: 'draft' });
		adapter.registerProvider(provider);

		await expect(adapter.isAvailable(user)).resolves.toBe(true);
		await expect(adapter.draft(user, 'Write a draft.')).resolves.toEqual({
			status: 'drafted',
			text: 'draft',
		});
		expect(provider.draft).toHaveBeenCalledWith(user, 'Write a draft.');
	});
});
