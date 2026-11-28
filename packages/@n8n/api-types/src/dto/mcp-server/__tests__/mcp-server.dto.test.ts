import { AddMcpServerToolsDto } from '../add-mcp-server-tools.dto';
import { BlockMcpServerUserDto } from '../block-mcp-server-user.dto';
import { CreateMcpServerDto } from '../create-mcp-server.dto';
import { DraftMcpServerToolDto } from '../draft-mcp-server-tool.dto';
import { DraftMcpServerWorkflowToolDto } from '../draft-mcp-server-workflow-tool.dto';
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

	it('does not accept a slug in an update, because a slug never changes', () => {
		expect(UpdateMcpServerDto.safeParse({ name: 'New name' }).success).toBe(true);
		expect(UpdateMcpServerDto.safeParse({ slug: 'new-slug' }).success).toBe(false);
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
		expect(DraftMcpServerToolDto.safeParse({ field: 'kind' }).success).toBe(false);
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
	});

	it('blocks a person by user id', () => {
		const userId = '0190a8d6-4a2e-7000-8000-0000000000d1';
		expect(BlockMcpServerUserDto.safeParse({ userId }).success).toBe(true);
		expect(BlockMcpServerUserDto.safeParse({ userId: 'someone' }).success).toBe(false);
	});
});
