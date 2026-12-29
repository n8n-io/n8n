import { returnJsonArray } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { router } from '../../../v2/actions/router';
import { createMockExecuteFunction } from '@test/nodes/Helpers';

describe.each(['channel', 'member'])('%s Get Many', (resource) => {
	it.each([true, false])('handles a 403 with Continue On Fail set to %s', async (enabled) => {
		const ctx = createMockExecuteFunction(
			{
				resource,
				operation: 'getAll',
				authentication: 'botToken',
				guildId: { value: '123' },
				returnAll: true,
				after: '',
			},
			mock<INode>(),
			enabled,
		);
		ctx.helpers.returnJsonArray = returnJsonArray;

		const request = vi.fn();
		if (resource === 'member') {
			const members = Array.from({ length: 100 }, (_, i) => ({ user: { id: String(i + 1) } }));
			request.mockResolvedValueOnce({ headers: {}, body: members });
		}
		request.mockRejectedValueOnce(
			Object.assign(new Error('Forbidden'), {
				statusCode: 403,
				error: { code: 50001, message: 'Missing Access' },
			}),
		);
		ctx.helpers.requestWithAuthentication = request;

		const result = router.call(ctx);
		if (enabled) {
			await expect(result).resolves.toEqual([
				[{ json: { error: 'Missing Access' }, pairedItem: { item: 0 } }],
			]);
		} else {
			await expect(result).rejects.toThrow('Missing Access');
		}
		if (resource === 'channel') {
			expect(request).toHaveBeenCalledTimes(1);
			return;
		}
		expect(request).toHaveBeenCalledTimes(2);
		expect(request).toHaveBeenNthCalledWith(
			2,
			expect.anything(),
			expect.objectContaining({ qs: { limit: 100, after: '100' } }),
		);
	});
});
