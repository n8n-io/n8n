import { GLOBAL_MEMBER_ROLE, GLOBAL_OWNER_ROLE, User } from '@n8n/db';
import { z } from 'zod';

import { type Call, operation, OperationError, permits } from '../operation';

describe('operation', () => {
	const call: Call = {
		user: new User(),
		ctx: {},
		scopes: ['tag:list'],
		signal: new AbortController().signal,
	};

	it('checks the current global role in addition to the editor grant', () => {
		const user = new User();
		const caller: Call = {
			...call,
			user,
			editorScopes: ['modelUsage:read', 'breakingChanges:list'],
		};
		user.role = GLOBAL_OWNER_ROLE;
		expect(permits(caller, { editor: 'modelUsage:read' })).toBe(true);
		expect(permits(caller, { editor: 'workersView:manage' })).toBe(false);

		user.role = GLOBAL_MEMBER_ROLE;
		expect(permits(caller, { editor: 'modelUsage:read' })).toBe(false);
		expect(permits(caller, { editor: 'breakingChanges:list' })).toBe(true);
	});

	it('describes the input before parsing and runs with the transformed value', async () => {
		const list = operation({
			name: 'list_tags',
			description: 'List tags.',
			risk: 'read',
			scope: 'tag:list',
			input: z.object({ page: z.string().transform(Number) }),
			run: async (_, { page }) => page + 1,
		});

		expect(list.schema).toMatchObject({ properties: { page: { type: 'string' } } });
		await expect(list.invoke(call, { page: '3' })).resolves.toBe(4);
	});

	it('reports the field and issue without including input values or dynamic keys', async () => {
		const list = operation({
			name: 'list_tags',
			description: 'List tags.',
			risk: 'read',
			scope: 'tag:list',
			input: z.object({ filters: z.record(z.string(), z.number()) }),
			run: async () => [],
		});

		const result = list.invoke(call, { filters: { privateKey: 'privateValue' } });
		await expect(result).rejects.toBeInstanceOf(OperationError);
		await expect(result).rejects.toThrow(/^Invalid input for filters: invalid_type\.$/);
	});
});
