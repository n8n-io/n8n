import {
	MCP_SERVER_TOOL_FIXED_VALUE_MAX_BYTES,
	MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH,
} from '../../../schemas/mcp-server.schema';
import { AddMcpServerAgentToolDto } from '../add-mcp-server-agent-tool.dto';
import { AddMcpServerNodeToolDto } from '../add-mcp-server-node-tool.dto';
import { AddMcpServerToolsDto } from '../add-mcp-server-tools.dto';
import { BlockMcpServerUserDto } from '../block-mcp-server-user.dto';
import { TrackMcpServerShareClickDto } from '../track-mcp-server-share-click.dto';
import { CreateMcpServerDto } from '../create-mcp-server.dto';
import { DraftMcpServerAgentToolDto } from '../draft-mcp-server-agent-tool.dto';
import { DraftMcpServerToolDto } from '../draft-mcp-server-tool.dto';
import { DraftMcpServerWorkflowToolDto } from '../draft-mcp-server-workflow-tool.dto';
import {
	ListMcpServerToolCallsDto,
	MCP_SERVER_TOOL_CALLS_DEFAULT_LIMIT,
	MCP_SERVER_TOOL_CALLS_MAX_LIMIT,
} from '../list-mcp-server-tool-calls.dto';
import { UpdateMcpServerToolDto } from '../update-mcp-server-tool.dto';
import { UpdateMcpServerDto } from '../update-mcp-server.dto';

describe('MCP server DTOs', () => {
	it('trims the name and the slug, and gives an empty description by default', () => {
		expect(CreateMcpServerDto.parse({ name: ' Sales tools ', slug: ' sales-tools ' })).toEqual({
			name: 'Sales tools',
			slug: 'sales-tools',
			description: '',
		});
	});

	it.each([
		'',
		'Sales-Tools',
		'-sales',
		'sales-',
		'sales--tools',
		'sales_tools',
		'../x',
		'a'.repeat(65),
	])('rejects the slug %j', (slug) => {
		expect(CreateMcpServerDto.safeParse({ name: 'Sales tools', slug }).success).toBe(false);
	});

	it('accepts a valid slug and expectedSlug in an update and rejects invalid ones', () => {
		expect(UpdateMcpServerDto.safeParse({ name: 'New name' }).success).toBe(true);
		expect(UpdateMcpServerDto.safeParse({ slug: 'new-slug' }).success).toBe(true);
		expect(
			UpdateMcpServerDto.safeParse({ slug: 'new-slug', expectedSlug: 'old-slug' }).success,
		).toBe(true);
		expect(UpdateMcpServerDto.safeParse({ slug: 'New Slug' }).success).toBe(false);
		expect(
			UpdateMcpServerDto.safeParse({ slug: 'new-slug', expectedSlug: 'Old Slug' }).success,
		).toBe(false);
	});

	describe('event definitions', () => {
		const draftVersionId = '0190a8d6-4a2e-7000-8000-0000000000d1';
		const event = {
			name: 'Order.v2_created-EU',
			description: '',
			filters: ['order_id', 'team-id'],
		};
		const update = (events: unknown[]) => UpdateMcpServerDto.safeParse({ draftVersionId, events });

		it('accepts a replacement list with new and existing events or an empty list', () => {
			const existing = { ...event, id: '0190a8d6-4a2e-7000-8000-0000000000d2', name: 'updated' };
			expect(update([event, existing]).data?.events).toEqual([event, existing]);
			expect(update([]).data?.events).toEqual([]);
		});

		it('accepts typed filters alongside simple string fields', () => {
			const filters = [
				'order_id',
				{ name: 'region', type: 'string', allowedValues: ['EU', 'US'] },
				{ name: 'retryCount', type: 'number', allowedValues: [0, 1] },
				{ name: 'paid', type: 'boolean' },
			];
			expect(update([{ ...event, filters }]).data?.events).toEqual([{ ...event, filters }]);
		});

		it.each([
			{ filters: ['team', { name: 'team', type: 'string' }] },
			{ filters: [{ name: 'region', type: 'string', allowedValues: ['EU', 'EU'] }] },
			{ filters: [{ name: 'region', type: 'string', allowedValues: [] }] },
			{ filters: [{ name: 'paid', type: 'boolean', allowedValues: ['true'] }] },
			{ filters: [{ name: 'count', type: 'number', allowedValues: ['1'] }] },
			{ name: '' },
			{ name: 'new order' },
			{ name: 'a'.repeat(65) },
			{ description: 'a'.repeat(501) },
			{ filters: ['order.id'] },
			{ filters: ['a'.repeat(65)] },
			{ filters: ['team', 'team'] },
			{ filters: Array.from({ length: 11 }, (_, i) => `field${i}`) },
		])('rejects an invalid event %j', (invalid) => {
			expect(update([{ ...event, ...invalid }]).success).toBe(false);
		});

		it('accepts at most 50 events with distinct names', () => {
			const events = Array.from({ length: 50 }, (_, i) => ({ ...event, name: `order${i}` }));
			expect(update(events).success).toBe(true);
			expect(update([...events, event]).success).toBe(false);
			expect(update([event, event]).success).toBe(false);
		});
	});

	it.each(['get_pipeline_summary', 'tool2', 'a'.repeat(64)])(
		'accepts the tool name %j',
		(toolName) => {
			expect(UpdateMcpServerToolDto.safeParse({ toolName }).success).toBe(true);
		},
	);

	it.each(['', 'Get_Summary', 'get-summary', 'get summary', 'a'.repeat(65)])(
		'rejects the tool name %j',
		(toolName) => {
			expect(UpdateMcpServerToolDto.safeParse({ toolName }).success).toBe(false);
		},
	);

	it('adds one agent tool, with optional text of the add step', () => {
		expect(AddMcpServerAgentToolDto.safeParse({ agentId: 'agent-1' }).success).toBe(true);
		expect(
			AddMcpServerAgentToolDto.safeParse({
				agentId: 'agent-1',
				toolName: 'write_post',
				description: 'Writes a post.',
				draftSource: 'ai',
			}).success,
		).toBe(true);
		expect(AddMcpServerAgentToolDto.safeParse({}).success).toBe(false);
		expect(AddMcpServerAgentToolDto.safeParse({ agentId: 'a', workflowIds: ['w'] }).success).toBe(
			false,
		);
		expect(AddMcpServerAgentToolDto.safeParse({ agentId: 'a', toolName: 'Bad' }).success).toBe(
			false,
		);
	});

	it('drafts an agent tool for the name or the description, not for an input', () => {
		expect(DraftMcpServerAgentToolDto.safeParse({ agentId: 'agent-1' }).success).toBe(true);
		expect(
			DraftMcpServerAgentToolDto.safeParse({ agentId: 'agent-1', field: 'toolName' }).success,
		).toBe(true);
		expect(
			DraftMcpServerAgentToolDto.safeParse({
				agentId: 'agent-1',
				field: 'description',
				current: { toolName: 'write_post', description: 'Writes a post.' },
			}).success,
		).toBe(true);
		expect(
			DraftMcpServerAgentToolDto.safeParse({ agentId: 'agent-1', field: 'inputDescription' })
				.success,
		).toBe(false);
	});

	it('adds tools from at least one workflow', () => {
		expect(AddMcpServerToolsDto.safeParse({ workflowIds: ['wf-1', 'wf-2'] }).success).toBe(true);
		expect(AddMcpServerToolsDto.safeParse({ workflowIds: [] }).success).toBe(false);
		expect(AddMcpServerToolsDto.safeParse({ workflowIds: ['w'.repeat(37)] }).success).toBe(false);
	});

	it('adds tools from at most 100 workflows, each with an id', () => {
		const ids = (count: number) => Array.from({ length: count }, (_, i) => `wf-${i}`);

		expect(AddMcpServerToolsDto.safeParse({ workflowIds: ids(100) }).success).toBe(true);
		expect(AddMcpServerToolsDto.safeParse({ workflowIds: ids(101) }).success).toBe(false);
		expect(AddMcpServerToolsDto.safeParse({ workflowIds: [''] }).success).toBe(false);
	});

	it('accepts input descriptions of at most 1000 characters when adding a tool', () => {
		const add = (description: string) =>
			AddMcpServerToolsDto.safeParse({
				workflowIds: ['wf-1'],
				inputDescriptions: { campaignId: description },
			});

		expect(add('The ID of the campaign.').success).toBe(true);
		expect(add('a'.repeat(1000)).success).toBe(true);
		expect(add('a'.repeat(1001)).success).toBe(false);
	});

	it('accepts a server description of at most 2000 characters', () => {
		expect(
			CreateMcpServerDto.safeParse({
				name: 'Sales tools',
				slug: 'sales-tools',
				description: 'a'.repeat(2000),
			}).success,
		).toBe(true);
		expect(
			CreateMcpServerDto.safeParse({
				name: 'Sales tools',
				slug: 'sales-tools',
				description: 'a'.repeat(2001),
			}).success,
		).toBe(false);
		expect(UpdateMcpServerDto.safeParse({ description: 'a'.repeat(2000) }).success).toBe(true);
		expect(UpdateMcpServerDto.safeParse({ description: 'a'.repeat(2001) }).success).toBe(false);
	});

	it('accepts a tool description of at most 2000 characters', () => {
		expect(UpdateMcpServerToolDto.safeParse({ description: 'a'.repeat(2000) }).success).toBe(true);
		expect(UpdateMcpServerToolDto.safeParse({ description: 'a'.repeat(2001) }).success).toBe(false);
	});

	it('drafts both fields, or one field for a "Generate" button', () => {
		expect(DraftMcpServerToolDto.parse({})).toEqual({});
		expect(DraftMcpServerToolDto.parse({ field: 'description' })).toEqual({ field: 'description' });
		expect(DraftMcpServerToolDto.parse({ field: 'toolName', persist: false })).toEqual({
			field: 'toolName',
			persist: false,
		});
		expect(DraftMcpServerToolDto.safeParse({ field: 'kind' }).success).toBe(false);
		expect(DraftMcpServerToolDto.safeParse({ persist: 'no' }).success).toBe(false);
	});

	it('drafts the description of one input only with its name', () => {
		expect(
			DraftMcpServerToolDto.parse({
				field: 'inputDescription',
				inputName: 'campaign_id',
				persist: false,
			}),
		).toEqual({ field: 'inputDescription', inputName: 'campaign_id', persist: false });
		expect(DraftMcpServerToolDto.safeParse({ field: 'inputDescription' }).success).toBe(false);
		expect(
			DraftMcpServerToolDto.safeParse({ field: 'inputDescription', inputName: '' }).success,
		).toBe(false);
		expect(DraftMcpServerToolDto.safeParse({ inputName: 'campaign_id' }).success).toBe(false);
		expect(
			DraftMcpServerToolDto.safeParse({ field: 'description', inputName: 'campaign_id' }).success,
		).toBe(false);
		expect(DraftMcpServerToolDto.safeParse({ extra: true }).success).toBe(false);
	});

	describe('fixed value limits', () => {
		const fixed = (value: unknown) =>
			UpdateMcpServerToolDto.safeParse({ inputs: { filters: { mode: 'fixed', value } } });
		const nested = (depth: number) => {
			let value: unknown = 1;
			for (let i = 0; i < depth; i++) value = [value];
			return value;
		};

		it('rejects a value that nests 2000 levels deep, without a stack overflow', () => {
			expect(fixed(JSON.parse(`${'['.repeat(2000)}${']'.repeat(2000)}`)).success).toBe(false);
		});

		it(`accepts ${MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH} levels and rejects one more`, () => {
			expect(fixed(nested(MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH)).success).toBe(true);
			expect(fixed(nested(MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH + 1)).success).toBe(false);
		});

		it(`accepts ${MCP_SERVER_TOOL_FIXED_VALUE_MAX_BYTES} bytes of JSON and rejects one more`, () => {
			// Two bytes go to the quotes of the string.
			const atLimit = 'a'.repeat(MCP_SERVER_TOOL_FIXED_VALUE_MAX_BYTES - 2);
			expect(fixed(atLimit).success).toBe(true);
			expect(fixed(`${atLimit}a`).success).toBe(false);
		});
	});

	it('sets AI and fixed settings of trigger inputs', () => {
		expect(
			UpdateMcpServerToolDto.parse({
				inputs: { campaign_id: { description: '  The ID of the campaign. ', required: true } },
			}),
		).toEqual({
			inputs: {
				campaign_id: { mode: 'ai', description: 'The ID of the campaign.', required: true },
			},
		});
		expect(
			UpdateMcpServerToolDto.parse({
				inputs: {
					campaign_id: { mode: 'ai', description: 'The ID.', required: false },
					days: { mode: 'fixed', value: 30 },
					active: { mode: 'fixed', value: true },
					region: { mode: 'fixed', value: 'eu' },
					tags: { mode: 'fixed', value: ['a', 'b'] },
					filters: { mode: 'fixed', value: { tier: 1 } },
					empty: { mode: 'fixed', value: null },
				},
			}),
		).toEqual({
			inputs: {
				campaign_id: { mode: 'ai', description: 'The ID.', required: false },
				days: { mode: 'fixed', value: 30 },
				active: { mode: 'fixed', value: true },
				region: { mode: 'fixed', value: 'eu' },
				tags: { mode: 'fixed', value: ['a', 'b'] },
				filters: { mode: 'fixed', value: { tier: 1 } },
				empty: { mode: 'fixed', value: null },
			},
		});
		expect(
			UpdateMcpServerToolDto.safeParse({ inputs: { campaign_id: { description: 'x' } } }).success,
		).toBe(false);
		expect(
			UpdateMcpServerToolDto.safeParse({ inputs: { campaign_id: { mode: 'fixed' } } }).success,
		).toBe(false);
		expect(
			UpdateMcpServerToolDto.safeParse({
				inputs: { campaign_id: { mode: 'fixed', value: 'c1', required: true } },
			}).success,
		).toBe(false);
		expect(
			UpdateMcpServerToolDto.safeParse({
				inputs: { campaign_id: { mode: 'expression', value: '={{ $json.id }}' } },
			}).success,
		).toBe(false);
		expect(
			UpdateMcpServerToolDto.safeParse({
				inputs: { campaign_id: { description: 'a'.repeat(1001), required: false } },
			}).success,
		).toBe(false);
		expect(
			UpdateMcpServerToolDto.safeParse({
				inputs: { campaign_id: { description: 'a'.repeat(1000), required: false } },
			}).success,
		).toBe(true);
		expect(
			UpdateMcpServerToolDto.safeParse({ inputs: { '': { description: '', required: false } } })
				.success,
		).toBe(false);
	});

	it('takes at most 200 input settings in one update', () => {
		const inputs = (count: number) =>
			Object.fromEntries(
				Array.from({ length: count }, (_, i) => [
					`input_${i}`,
					{ description: '', required: false },
				]),
			);

		expect(UpdateMcpServerToolDto.safeParse({ inputs: inputs(200) }).success).toBe(true);
		expect(UpdateMcpServerToolDto.safeParse({ inputs: inputs(201) }).success).toBe(false);
	});

	it('accepts optional tool text and draft source when adding a tool', () => {
		expect(
			AddMcpServerToolsDto.parse({
				workflowIds: ['wf-1'],
				toolName: 'get_numbers',
				description: '  Returns campaign numbers.  ',
				draftSource: 'ai',
			}),
		).toEqual({
			workflowIds: ['wf-1'],
			toolName: 'get_numbers',
			description: 'Returns campaign numbers.',
			draftSource: 'ai',
		});
		expect(
			AddMcpServerToolsDto.safeParse({ workflowIds: ['wf-1'], toolName: 'Bad-Name' }).success,
		).toBe(false);
	});

	it('drafts a workflow before add, with optional field and current text', () => {
		expect(DraftMcpServerWorkflowToolDto.parse({ workflowId: 'wf-1' })).toEqual({
			workflowId: 'wf-1',
		});
		expect(
			DraftMcpServerWorkflowToolDto.parse({
				workflowId: 'wf-1',
				field: 'description',
				current: { toolName: 'get_numbers', description: 'Old text' },
			}),
		).toEqual({
			workflowId: 'wf-1',
			field: 'description',
			current: { toolName: 'get_numbers', description: 'Old text' },
		});
		expect(DraftMcpServerWorkflowToolDto.safeParse({ workflowId: '' }).success).toBe(false);
		expect(
			DraftMcpServerWorkflowToolDto.safeParse({ workflowId: 'wf-1', field: 'unknown' }).success,
		).toBe(false);
		expect(
			DraftMcpServerWorkflowToolDto.safeParse({ workflowId: 'wf-1', field: 'inputDescription' })
				.success,
		).toBe(false);
	});

	it('takes a node with its credentials, also a Gateway credits slot, and nothing else', () => {
		const node = {
			name: ' Post to team ',
			nodeType: 'n8n-nodes-base.slackTool',
			nodeTypeVersion: 2.3,
			credentials: {
				slackApi: { id: 'cred-1', name: 'Slack' },
				openAiApi: { id: null, name: '', __aiGatewayManaged: true },
			},
		};
		expect(AddMcpServerNodeToolDto.parse({ node })).toEqual({
			node: { ...node, name: 'Post to team', nodeParameters: {} },
		});
		expect(AddMcpServerNodeToolDto.safeParse({ node: { ...node, name: ' ' } }).success).toBe(false);
		expect(AddMcpServerNodeToolDto.safeParse({ node: { ...node, position: [0, 0] } }).success).toBe(
			false,
		);
		expect(
			AddMcpServerNodeToolDto.safeParse({
				node: { ...node, credentials: { slackApi: { id: null, name: 'Slack' } } },
			}).success,
		).toBe(false);
	});

	it('blocks a person by user id', () => {
		const userId = '0190a8d6-4a2e-7000-8000-0000000000d1';
		expect(BlockMcpServerUserDto.safeParse({ userId }).success).toBe(true);
		expect(BlockMcpServerUserDto.safeParse({ userId: 'someone' }).success).toBe(false);
	});

	it('parses tool call log query filters, sorting, and pagination', () => {
		const userId = '0190a8d6-4a2e-7000-8000-0000000000d1';
		expect(ListMcpServerToolCallsDto.parse({})).toEqual({
			sortBy: 'startedAt',
			sortDirection: 'desc',
			limit: MCP_SERVER_TOOL_CALLS_DEFAULT_LIMIT,
			offset: 0,
		});
		expect(
			ListMcpServerToolCallsDto.parse({
				toolName: ' get_pipeline ',
				userId,
				status: 'error',
				startedAfter: '2026-11-24T10:00:00.000Z',
				startedBefore: '2026-11-25T10:00:00+02:00',
				sortBy: 'durationMs',
				sortDirection: 'asc',
				limit: '50',
				offset: '25',
			}),
		).toEqual({
			toolName: 'get_pipeline',
			userId,
			status: 'error',
			startedAfter: '2026-11-24T10:00:00.000Z',
			startedBefore: '2026-11-25T10:00:00+02:00',
			sortBy: 'durationMs',
			sortDirection: 'asc',
			limit: 50,
			offset: 25,
		});

		expect(ListMcpServerToolCallsDto.safeParse({ status: 'running' }).success).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ sortBy: 'caller' }).success).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ sortDirection: 'up' }).success).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ userId: 'not-a-uuid' }).success).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ startedAfter: 'yesterday' }).success).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ limit: 0 }).success).toBe(false);
		expect(
			ListMcpServerToolCallsDto.safeParse({ limit: MCP_SERVER_TOOL_CALLS_MAX_LIMIT + 1 }).success,
		).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ offset: -1 }).success).toBe(false);
		expect(ListMcpServerToolCallsDto.safeParse({ offset: 10_000 }).success).toBe(true);
		expect(ListMcpServerToolCallsDto.safeParse({ offset: 10_001 }).success).toBe(false);
	});

	it('accepts known client and method for public share clicks and rejects unknown values or extra keys', () => {
		expect(TrackMcpServerShareClickDto.parse({ client: 'claude-ai', method: 'deep_link' })).toEqual(
			{
				client: 'claude-ai',
				method: 'deep_link',
			},
		);
		expect(
			TrackMcpServerShareClickDto.safeParse({ client: 'unknown', method: 'deep_link' }).success,
		).toBe(false);
		expect(
			TrackMcpServerShareClickDto.safeParse({ client: 'cursor', method: 'open' }).success,
		).toBe(false);
		expect(
			TrackMcpServerShareClickDto.safeParse({
				client: 'cursor',
				method: 'copy_url',
				extra: 'nope',
			}).success,
		).toBe(false);
	});
});
