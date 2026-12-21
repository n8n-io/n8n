import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import {
	fetchAssistantUsage,
	fetchAssistantUsageProjects,
	fetchAssistantUsageUsers,
} from '../assistantUsage.api';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal()),
	makeRestApiRequest: vi.fn(),
}));

const context = { baseUrl: 'http://localhost:5678/rest' } as IRestApiContext;
const range = {
	startDate: new Date('2026-11-01T00:00:00.000Z'),
	endDate: new Date('2026-11-30T23:59:59.999Z'),
};
const rangeQuery = {
	startDate: '2026-11-01T00:00:00.000Z',
	endDate: '2026-11-30T23:59:59.999Z',
};
const values = {
	conversations: 1,
	messages: 2,
	workflowsCreated: 3,
	agentsCreated: 4,
	dataTablesCreated: 5,
	inputTokens: 60,
	outputTokens: 7,
};

describe('assistantUsage.api', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('reads the usage from the Assistant source, with each day in the time zone of the report', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({
			granularity: 'day',
			timeZone: 'Asia/Tokyo',
			totals: {
				conversations: { value: 1, deviation: null },
				messages: { value: 2, deviation: null },
				activeUsers: { value: 1, deviation: null },
				workflowsCreated: { value: 3, deviation: null },
				agentsCreated: { value: 4, deviation: null },
				dataTablesCreated: { value: 5, deviation: null },
				inputTokens: { value: 60, deviation: null },
			},
			// Midnight of November 18 in Tokyo.
			series: [{ date: '2026-11-17T15:00:00.000Z', values }],
		});

		const usage = await fetchAssistantUsage(context, { ...range, projectId: 'project-1' });

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', '/insights/sources/assistant', {
			...rangeQuery,
			projectId: 'project-1',
			timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		});
		expect(usage).toEqual({
			summary: {
				conversations: 1,
				messages: 2,
				activeUsers: 1,
				workflowsCreated: 3,
				agentsCreated: 4,
				dataTablesCreated: 5,
			},
			byDay: [{ date: '2026-11-18', ...values }],
		});
	});

	it('reads the users, and leaves out the project and the sort when there are none', async () => {
		const attributes = { firstName: null, lastName: null, email: null, lastUsedAt: null };
		vi.mocked(makeRestApiRequest).mockResolvedValue({
			count: 1,
			data: [{ id: null, attributes, values }],
		});

		const users = await fetchAssistantUsageUsers(context, { ...range, skip: 10, take: 10 });

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/insights/sources/assistant/breakdowns/user',
			{ ...rangeQuery, skip: 10, take: 10 },
		);
		expect(users).toEqual({ count: 1, data: [{ userId: null, ...attributes, ...values }] });
	});

	it('reads the projects, and sends the page and the sort', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({
			count: 1,
			data: [{ id: 'project-1', attributes: { name: 'Support', type: 'team' }, values }],
		});

		const projects = await fetchAssistantUsageProjects(context, {
			...range,
			skip: 10,
			take: 10,
			sortBy: 'messages:asc',
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/insights/sources/assistant/breakdowns/project',
			{ ...rangeQuery, skip: 10, take: 10, sortBy: 'messages:asc' },
		);
		expect(projects).toEqual({
			count: 1,
			data: [{ projectId: 'project-1', name: 'Support', type: 'team', ...values }],
		});
	});
});
