import type { GuardedRequest } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { inNodeRequestScope, refuseOutsideScope } from '../sim-request-scope';

describe('node requests outside a scope', () => {
	const node = mock<INode>({ name: 'Sheets' });
	const sent: GuardedRequest = {
		library: 'axios',
		options: { url: 'https://sheets.googleapis.com/v4/spreadsheets/abc' },
	};

	it('refuses a request that no scope covers, and names the host', async () => {
		await expect(refuseOutsideScope(sent.options, node, sent)).rejects.toThrow(
			'The request to sheets.googleapis.com came from a path outside of them, so it was not sent',
		);
	});

	it('leaves a request inside a scope alone, also after an await', async () => {
		const answer = await inNodeRequestScope(async () => {
			await Promise.resolve();
			return await refuseOutsideScope(sent.options, node, sent);
		});

		expect(answer).toBeUndefined();
	});
});
