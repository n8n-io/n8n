import get from 'lodash/get';
import has from 'lodash/has';
import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INode,
	INodeProperties,
	INodePropertyRegexValidation,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { DateTime, Settings } from 'luxon';
import type { MockInstance } from 'vitest';

import * as GenericFunctions from '../GenericFunctions';
import { listSearch } from '../v2/methods';
import { ISSUE } from '../v2/properties';
import { LinearV2 } from '../v2/LinearV2.node';

const node = new LinearV2({
	displayName: 'Linear',
	name: 'linear',
	group: [],
	description: 'Consume Linear API',
});

type Params = IDataObject & { resource: string; operation: string };

/** Runs the node like n8n does: one parameter set per input item, locators as `__rl` values */
async function run(params: Params | Params[], { continueOnFail = false } = {}) {
	const perItem = Array.isArray(params) ? params : [params];
	const ctx = {
		getInputData: () => perItem.map(() => ({ json: {} })),
		getNode: () => ({ name: 'Linear' }),
		getTimezone: () => 'Europe/Berlin',
		continueOnFail: () => continueOnFail,
		getNodeParameter: (path: string, i: number, fallback?: unknown, options?: IDataObject) => {
			// Like n8n core: a missing parameter without a fallback is an error, and a stored
			// parameter can still resolve to undefined through an expression
			if (!has(perItem[i], path) && fallback === undefined) {
				throw new Error(`Could not get parameter "${path}"`);
			}
			const value: unknown = has(perItem[i], path) ? get(perItem[i], path) : fallback;
			const isLocator = typeof value === 'object' && value !== null && '__rl' in value;
			return isLocator && options?.extractValue ? (value as IDataObject).value : value;
		},
		helpers: {
			returnJsonArray: (data: IDataObject | IDataObject[]) =>
				[data].flat().map((json) => ({ json })),
			constructExecutionMetaData: (data: object[], { itemData }: { itemData: object }) =>
				data.map((entry) => ({ ...entry, pairedItem: itemData })),
		},
	} as unknown as IExecuteFunctions;
	return await node.execute.call(ctx);
}

const rl = (value: string) => ({ __rl: true, mode: 'id', value });
const lastRequest = (spy: MockInstance<typeof GenericFunctions.linearApiRequest>) =>
	spy.mock.calls.at(-1)?.[0] as { query: string; variables: IDataObject };

describe('Linear v2', () => {
	let request: MockInstance<typeof GenericFunctions.linearApiRequest>;
	let requestAll: MockInstance<typeof GenericFunctions.linearApiRequestAllItems>;

	beforeEach(() => {
		request = vi.spyOn(GenericFunctions, 'linearApiRequest');
		requestAll = vi.spyOn(GenericFunctions, 'linearApiRequestAllItems');
	});

	afterEach(() => vi.restoreAllMocks());

	describe('description', () => {
		const properties = node.description.properties;
		const operationSelectors = properties.filter((property) => property.name === 'operation');

		it('lists an operation selector with labelled actions for every resource', () => {
			const resourceSelector = properties.find((property) => property.name === 'resource');

			expect(operationSelectors).toHaveLength(resourceSelector?.options?.length ?? 0);
			for (const selector of operationSelectors) {
				for (const option of selector.options ?? []) {
					expect(option).toEqual(expect.objectContaining({ action: expect.any(String) }));
				}
			}
		});

		it('registers a listSearch method for every locator list mode', () => {
			const collect = (property: INodeProperties): INodeProperties[] => [
				property,
				...((property.options ?? []) as INodeProperties[])
					.filter((o) => 'type' in o)
					.flatMap(collect),
			];
			const methods = properties
				.flatMap(collect)
				.flatMap((property) => property.modes ?? [])
				.map((mode) => mode.typeOptions?.searchListMethod)
				.filter(Boolean);

			expect(methods.length).toBeGreaterThan(0);
			expect(methods.filter((method) => !(method! in node.methods.listSearch))).toEqual([]);
		});

		it('never marks a field inside a collection as required', () => {
			const requiredInCollection = properties
				.filter((property) => property.type === 'collection')
				.flatMap((property) => property.options as INodeProperties[])
				.filter((option) => option.required);

			expect(requiredInCollection).toEqual([]);
		});

		it('offers no operation that uses a deprecated Linear mutation', () => {
			const operationsOf = (resource: string) =>
				operationSelectors
					.find((selector) => selector.displayOptions?.show?.resource?.includes(resource))
					?.options?.map((option) => (option as { value: string }).value);

			// cycleCreate always fails, projectArchive and projectUpdateDelete are deprecated
			expect(operationsOf('cycle')).not.toContain('create');
			expect(operationsOf('project')).not.toContain('archive');
			expect(operationsOf('projectUpdate')).not.toContain('delete');
			expect(operationsOf('projectUpdate')).toContain('archive');
		});

		it('accepts issue URLs that include the title slug', () => {
			const urlMode = ISSUE.modes?.find((mode) => mode.name === 'url');
			const validation = urlMode?.validation?.[0] as INodePropertyRegexValidation;
			const url = 'https://linear.app/acme/issue/CE-123/some-issue-title';

			// n8n anchors validation regexes to the whole value
			expect(new RegExp(`^${validation.properties.regex}$`).test(url)).toBe(true);
			expect(url.match(new RegExp(urlMode!.extractValue!.regex))?.[1]).toBe('CE-123');
		});
	});

	describe('operations', () => {
		it('get: queries the record by the locator value', async () => {
			request.mockResolvedValue({ data: { cycle: { id: 'c1' } } });

			const result = await run({ resource: 'cycle', operation: 'get', cycleId: rl('c1') });

			expect(lastRequest(request).query).toContain('cycle(id: $id)');
			expect(lastRequest(request).variables).toEqual({ id: 'c1' });
			expect(result).toEqual([[{ json: { id: 'c1' }, pairedItem: { item: 0 } }]]);
		});

		it('create: sends one typed input with set fields, locator values, and timeless dates', async () => {
			request.mockResolvedValue({ data: { issueCreate: { success: true, issue: { id: 'i1' } } } });

			const result = await run({
				resource: 'issue',
				operation: 'create',
				teamId: rl('team-1'),
				title: 'Bug',
				additionalFields: {
					assigneeId: rl('user-1'),
					cycleId: rl(''),
					dueDate: '2026-03-01T14:30:00.000Z',
					priority: 0,
				},
			});

			expect(lastRequest(request).query).toContain('$input: IssueCreateInput!');
			expect(lastRequest(request).variables).toEqual({
				input: {
					teamId: 'team-1',
					title: 'Bug',
					assigneeId: 'user-1',
					dueDate: '2026-03-01',
					priority: 0,
				},
			});
			expect(result[0][0].json).toEqual({ id: 'i1' });
		});

		it('create: leaves out an empty optional team so Linear creates a workspace label', async () => {
			request.mockResolvedValue({ data: { issueLabelCreate: { success: true, issueLabel: {} } } });

			await run({
				resource: 'label',
				operation: 'create',
				name: 'bug',
				teamId: rl(''),
				additionalFields: {},
			});

			expect(lastRequest(request).query).toContain('issueLabelCreate(input: $input)');
			expect(lastRequest(request).variables).toEqual({ input: { name: 'bug' } });
		});

		it('create: applies resource transforms', async () => {
			request.mockResolvedValue({ data: { customerCreate: { success: true, customer: {} } } });

			await run({
				resource: 'customer',
				operation: 'create',
				name: 'Acme',
				additionalFields: { domains: 'acme.com, acme.io,' },
			});

			expect(lastRequest(request).variables).toEqual({
				input: { name: 'Acme', domains: ['acme.com', 'acme.io'] },
			});
		});

		it('create: reads the payload field of the resource', async () => {
			request.mockResolvedValue({
				data: { customerNeedCreate: { success: true, need: { id: 'n1' } } },
			});

			const result = await run({
				resource: 'customerNeed',
				operation: 'create',
				customerId: rl('cust-1'),
				additionalFields: {},
			});

			expect(lastRequest(request).query).toContain('need {');
			expect(result[0][0].json).toEqual({ id: 'n1' });
		});

		it('update: sends only the selected fields', async () => {
			request.mockResolvedValue({ data: { initiativeUpdate: { success: true, initiative: {} } } });

			await run({
				resource: 'initiative',
				operation: 'update',
				initiativeId: rl('init-1'),
				updateFields: { targetDate: '2026-06-30T00:00:00.000Z' },
			});

			expect(lastRequest(request).query).toContain('initiativeUpdate(id: $id, input: $input)');
			expect(lastRequest(request).variables).toEqual({
				id: 'init-1',
				input: { targetDate: '2026-06-30' },
			});
		});

		it('throws when Linear reports that a mutation was not successful', async () => {
			request.mockResolvedValue({ data: { teamMembershipCreate: { success: false } } });

			await expect(
				run({ resource: 'teamMembership', operation: 'create', teamId: rl('t'), userId: rl('u') }),
			).rejects.toThrow('Linear did not complete "teamMembershipCreate"');
		});

		it('delete: returns the mutation result', async () => {
			request.mockResolvedValue({ data: { commentDelete: { success: true } } });

			const result = await run({ resource: 'comment', operation: 'delete', commentId: 'cm-1' });

			expect(lastRequest(request).query).toContain('commentDelete(id: $id) { success }');
			expect(result[0][0].json).toEqual({ success: true });
		});

		it('getAll: lists the records of a parent for every input item', async () => {
			requestAll.mockImplementation(async (_path, body) => [
				{ id: `att-${body?.variables.parentId as string}` },
			]);
			const params = (issueId: string) => ({
				resource: 'attachment',
				operation: 'getAll',
				issueId: rl(issueId),
				returnAll: false,
				limit: 5,
			});

			const result = await run([params('CE-1'), params('CE-2')]);

			expect(requestAll).toHaveBeenCalledWith(
				'data.issue.attachments',
				expect.objectContaining({
					query: expect.stringContaining('issue(id: $parentId) { attachments('),
				}),
				5,
				250,
			);
			expect(result).toEqual([
				[
					{ json: { id: 'att-CE-1' }, pairedItem: { item: 0 } },
					{ json: { id: 'att-CE-2' }, pairedItem: { item: 1 } },
				],
			]);
		});

		it('getAll: builds the Linear filter from the selected filters', async () => {
			requestAll.mockResolvedValue([]);

			await run({
				resource: 'issue',
				operation: 'getAll',
				returnAll: true,
				filters: {
					teamId: rl('team-1'),
					labelIds: ['label-1', 'label-2'],
					priority: 0,
					projectMilestoneId: 'milestone-1',
					createdAfter: '2026-12-01T00:00:00.000Z',
					updatedBefore: '2026-12-31T00:00:00.000Z',
					dueAfter: DateTime.fromISO('2026-12-24T23:30:00.000+02:00', { setZone: true }),
					dueBefore: '2027-01-15T00:00:00.000Z',
				},
			});

			const [path, body, limit] = requestAll.mock.calls[0];
			expect(path).toBe('data.issues');
			expect(limit).toBeUndefined();
			expect((body as { variables: IDataObject }).variables.filter).toEqual({
				team: { id: { eq: 'team-1' } },
				projectMilestone: { id: { eq: 'milestone-1' } },
				labels: { some: { id: { in: ['label-1', 'label-2'] } } },
				priority: { eq: 0 },
				createdAt: { gte: '2026-12-01T00:00:00.000Z' },
				updatedAt: { lte: '2026-12-31T00:00:00.000Z' },
				dueDate: { gte: '2026-12-24', lte: '2027-01-15' },
			});
		});

		it('getAll: keeps issue queries under the complexity limit and returns the exact limit', async () => {
			requestAll.mockResolvedValue(Array.from({ length: 200 }, (_, id) => ({ id })));

			const result = await run({
				resource: 'issue',
				operation: 'getAll',
				returnAll: false,
				limit: 120,
				filters: {},
			});

			const [, body, limit, pageSize] = requestAll.mock.calls[0];
			expect(body?.query).toContain('labels(first: 25)');
			expect([limit, pageSize]).toEqual([120, 100]);
			expect(result[0]).toHaveLength(120);
		});

		it('getAll: accepts labels from an expression that gives comma-separated IDs', async () => {
			requestAll.mockResolvedValue([]);

			await run({
				resource: 'issue',
				operation: 'getAll',
				returnAll: true,
				filters: { labelIds: 'label-1, label-2' },
			});

			expect(requestAll.mock.calls[0][1]?.variables.filter).toEqual({
				labels: { some: { id: { in: ['label-1', 'label-2'] } } },
			});
		});

		it('update: leaves out a list of IDs when an expression resolves to an empty string', async () => {
			request.mockResolvedValue({ data: { issueUpdate: { success: true, issue: {} } } });

			await run({
				resource: 'issue',
				operation: 'update',
				issueId: rl('issue-1'),
				updateFields: { labelIds: '', subscriberIds: [], title: 'New' },
			});

			// Only an explicit empty list clears the field
			expect(lastRequest(request).variables.input).toEqual({ subscriberIds: [], title: 'New' });
		});

		it.each(['initiativeId', 'issueId', 'projectId', 'teamId'])(
			'document create: accepts %s as the container',
			async (parent) => {
				request.mockResolvedValue({ data: { documentCreate: { success: true, document: {} } } });

				await run({
					resource: 'document',
					operation: 'create',
					title: 'Spec',
					additionalFields: { [parent]: rl('parent-1') },
				});

				expect(lastRequest(request).variables.input).toEqual({
					title: 'Spec',
					[parent]: 'parent-1',
				});
			},
		);

		it('getAll: reads a date filter without an offset in the workflow time zone', async () => {
			requestAll.mockResolvedValue([]);

			await run({
				resource: 'issue',
				operation: 'getAll',
				returnAll: true,
				filters: {
					createdAfter: '2026-12-01T09:00:00',
					createdBefore: '2026-12-02T09:00:00.000Z',
				},
			});

			expect(requestAll.mock.calls[0][1]?.variables.filter).toEqual({
				createdAt: { gte: '2026-12-01T09:00:00.000+01:00', lte: '2026-12-02T09:00:00.000Z' },
			});
		});

		it('create: leaves out a date field that the user added but left empty', async () => {
			request.mockResolvedValue({ data: { issueCreate: { success: true, issue: {} } } });

			await run({
				resource: 'issue',
				operation: 'create',
				teamId: rl('team-1'),
				title: 'Bug',
				additionalFields: { dueDate: '', subscriberIds: 'user-1' },
			});

			expect(lastRequest(request).variables).toEqual({
				input: { teamId: 'team-1', title: 'Bug', subscriberIds: ['user-1'] },
			});
		});

		it('getAll: reads only the filters that the user added', async () => {
			requestAll.mockResolvedValue([]);

			await run({
				resource: 'issue',
				operation: 'getAll',
				returnAll: false,
				limit: 50,
				filters: {},
			});

			const [, body, limit] = requestAll.mock.calls[0];
			expect(limit).toBe(50);
			expect(body?.variables.filter).toEqual({});
		});

		it('getAll: leaves out a filter whose expression resolves to nothing', async () => {
			requestAll.mockResolvedValue([]);
			await run({
				resource: 'issue',
				operation: 'getAll',
				returnAll: true,
				filters: { teamId: rl('team-1'), assigneeId: undefined },
			});

			expect(requestAll.mock.calls[0][1]?.variables.filter).toEqual({
				team: { id: { eq: 'team-1' } },
			});
		});

		it('keeps the explanation from Linear in the error item when continueOnFail is enabled', async () => {
			// Linear sends a short message and a readable explanation (userPresentableMessage)
			request.mockRejectedValue(
				new NodeApiError(
					{ name: 'Linear' } as INode,
					{},
					{
						message: 'status not in scope',
						description: 'The status "Backlog" is not available to the project\'s lead team.',
					},
				),
			);

			const result = await run(
				{ resource: 'project', operation: 'create', name: 'P', teamIds: ['t1'] },
				{ continueOnFail: true },
			);

			expect(result[0][0].json).toEqual({
				error: 'status not in scope',
				description: 'The status "Backlog" is not available to the project\'s lead team.',
			});
		});

		it('returns an error item per failed input when continueOnFail is enabled', async () => {
			request
				.mockResolvedValueOnce({ data: { team: { id: 't1' } } })
				.mockRejectedValueOnce(new Error('Entity not found'));
			const params = (teamId: string) => ({
				resource: 'team',
				operation: 'get',
				teamId: rl(teamId),
			});

			const result = await run([params('t1'), params('t2')], { continueOnFail: true });

			expect(result).toEqual([
				[
					{ json: { id: 't1' }, pairedItem: { item: 0 } },
					{ json: { error: 'Entity not found' }, pairedItem: { item: 1 } },
				],
			]);
		});
	});

	describe('listSearch', () => {
		const ctx = {} as ILoadOptionsFunctions;
		const page = (connection: string, nodes: IDataObject[]) => ({
			data: { [connection]: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } },
		});

		it('filters issues by team key and number when the term is an identifier', async () => {
			request.mockResolvedValue(page('issues', [{ id: 'u1', identifier: 'CE-123', title: 'Fix' }]));

			const result = await listSearch.getIssues.call(ctx, 'ce-123');

			expect(lastRequest(request).variables.filter).toEqual({
				and: [{ number: { eq: 123 } }, { team: { key: { eqIgnoreCase: 'ce' } } }],
			});
			expect(result.results).toEqual([{ name: 'CE-123 — Fix', value: 'u1' }]);
		});

		it('filters issues by title otherwise', async () => {
			request.mockResolvedValue(page('issues', []));

			await listSearch.getIssues.call(ctx, 'fix');

			expect(lastRequest(request).variables.filter).toEqual({
				title: { containsIgnoreCase: 'fix' },
			});
		});

		it('lets Linear filter the records, so matches on later pages are found', async () => {
			request.mockResolvedValue({
				data: {
					documents: {
						nodes: [{ id: 'd1', title: 'Spec' }],
						pageInfo: { hasNextPage: true, endCursor: 'c2' },
					},
				},
			});

			const result = await listSearch.getDocuments.call(ctx, 'spec', 'c1');

			expect(lastRequest(request).query).toContain('$filter: DocumentFilter');
			expect(lastRequest(request).variables).toEqual({
				first: 50,
				after: 'c1',
				filter: { title: { containsIgnoreCase: 'spec' } },
			});
			expect(result).toEqual({ results: [{ name: 'Spec', value: 'd1' }], paginationToken: 'c2' });
		});

		describe('states', () => {
			const states = page('workflowStates', [
				{ id: 's1', name: 'Todo', team: { key: 'ENG' } },
				{ id: 's2', name: 'Todo', team: { key: 'OPS' } },
			]);
			const withParameters = (parameters: IDataObject) =>
				({
					getCurrentNodeParameters: () => parameters,
					getCurrentNodeParameter: (path: string) => get(get(parameters, path), 'value'),
				}) as unknown as ILoadOptionsFunctions;

			it('shows the team key when no team is selected', async () => {
				request.mockResolvedValue(states);

				const result = await listSearch.getStates.call(withParameters({}), 'todo');

				expect(lastRequest(request).variables.filter).toEqual({
					name: { containsIgnoreCase: 'todo' },
				});
				expect(result.results).toEqual([
					{ name: 'ENG — Todo', value: 's1' },
					{ name: 'OPS — Todo', value: 's2' },
				]);
			});

			it('shows only the states of the selected team', async () => {
				request.mockResolvedValue(states);

				await listSearch.getStates.call(withParameters({ teamId: rl('team-1') }));

				expect(lastRequest(request).variables.filter).toEqual({ team: { id: { eq: 'team-1' } } });
			});

			it('uses the team of the issue when an update keeps the team', async () => {
				request
					.mockResolvedValueOnce({ data: { issue: { team: { id: 'team-2' } } } })
					.mockResolvedValueOnce(states);

				await listSearch.getStates.call(
					withParameters({ issueId: rl('CE-1'), updateFields: { stateId: rl('') } }),
				);

				expect(request.mock.calls[0][0]).toEqual(
					expect.objectContaining({ variables: { id: 'CE-1' } }),
				);
				expect(lastRequest(request).variables.filter).toEqual({ team: { id: { eq: 'team-2' } } });
			});

			it('ignores a team set with an expression', async () => {
				request.mockResolvedValue(states);

				await listSearch.getStates.call(withParameters({ teamId: rl('={{ $json.team }}') }));

				expect(lastRequest(request).variables.filter).toEqual({});
			});
		});
	});

	describe('normalizeTimelessDates', () => {
		it('converts Luxon DateTime values from expressions such as {{ $today }}', () => {
			const fields: IDataObject = {
				dueDate: DateTime.fromISO('2026-12-24T23:30:00.000+02:00', { setZone: true }),
			};

			GenericFunctions.normalizeTimelessDates(fields);

			// Keeps the calendar date of the expression, not the UTC date
			expect(fields.dueDate).toBe('2026-12-24');
		});

		it('leaves out an invalid Luxon DateTime, so an update does not clear the date', () => {
			const fields: IDataObject = { dueDate: DateTime.fromISO('not a date') };

			GenericFunctions.normalizeTimelessDates(fields);

			expect(fields).toEqual({});
		});

		it('converts a JS Date to its calendar date in the workflow time zone', () => {
			const defaultZone = Settings.defaultZone;
			Settings.defaultZone = 'Europe/Berlin';
			try {
				const fields: IDataObject = { dueDate: new Date('2026-12-31T00:30:00.000+01:00') };

				GenericFunctions.normalizeTimelessDates(fields);

				expect(fields.dueDate).toBe('2026-12-31');
			} finally {
				Settings.defaultZone = defaultZone;
			}
		});

		it('converts timestamps and Date values to YYYY-MM-DD', () => {
			const fields = {
				dueDate: '2026-03-01T14:30:00.000Z',
				targetDate: new Date('2026-03-02T14:30:00.000Z'),
				name: 'Untouched',
			};

			GenericFunctions.normalizeTimelessDates(fields);

			expect(fields).toEqual({
				dueDate: '2026-03-01',
				targetDate: '2026-03-02',
				name: 'Untouched',
			});
		});
	});
});
