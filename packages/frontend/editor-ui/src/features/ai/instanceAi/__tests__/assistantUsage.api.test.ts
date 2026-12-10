import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as apiUtils from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';

import { fetchAssistantUsageProjects } from '../assistantUsage.api';

vi.mock('@n8n/rest-api-client');

// The page tests mock this file, so the endpoint path and the query are pinned here.
describe('fetchAssistantUsageProjects', () => {
	const context = { baseUrl: '/rest', pushRef: 'x' } as IRestApiContext;
	const range = {
		startDate: new Date('2026-11-01T00:00:00.000Z'),
		endDate: new Date('2026-11-30T23:59:59.999Z'),
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('gets one page of the projects, with the range as ISO dates', async () => {
		const response = { count: 0, data: [] };
		vi.mocked(apiUtils.makeRestApiRequest).mockResolvedValue(response);

		const result = await fetchAssistantUsageProjects(context, {
			...range,
			skip: 10,
			take: 10,
			sortBy: 'messages:asc',
		});

		expect(apiUtils.makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/assistant/usage/projects',
			{
				startDate: '2026-11-01T00:00:00.000Z',
				endDate: '2026-11-30T23:59:59.999Z',
				skip: 10,
				take: 10,
				sortBy: 'messages:asc',
			},
		);
		expect(result).toBe(response);
	});

	it('leaves out the sort when there is none, so the backend sorts by tokens', async () => {
		vi.mocked(apiUtils.makeRestApiRequest).mockResolvedValue({ count: 0, data: [] });

		await fetchAssistantUsageProjects(context, { ...range, skip: 0, take: 10 });

		expect(apiUtils.makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/assistant/usage/projects',
			{
				startDate: '2026-11-01T00:00:00.000Z',
				endDate: '2026-11-30T23:59:59.999Z',
				skip: 0,
				take: 10,
			},
		);
	});
});
