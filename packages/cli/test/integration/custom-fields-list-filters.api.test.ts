import { randomUUID } from 'node:crypto';

import type { CustomFieldDefinitionResponse, CustomFieldsFilter } from '@n8n/api-types';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';

import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'ai', 'custom-fields'],
	enabledFeatures: ['feat:sharing', 'feat:folders'],
	modules: ['custom-fields'],
});

let owner: User;
let member: User;
let project: Project;
let department: CustomFieldDefinitionResponse;

const optionId = (definition: CustomFieldDefinitionResponse, label: string) =>
	definition.options.find((option) => option.label === label)!.id;

const defineField = async (body: Record<string, unknown>) => {
	const response = await testServer
		.authAgentFor(owner)
		.post('/custom-fields')
		.send({ appliesTo: ['workflow', 'agent'], ...body })
		.expect(200);
	return response.body.data as CustomFieldDefinitionResponse;
};

const workflowWith = async (name: string, customFields?: Record<string, unknown>) => {
	const workflow = await createWorkflow({ name }, project);
	if (customFields) {
		await testServer
			.authAgentFor(owner)
			.patch(`/workflows/${workflow.id}`)
			.send({ customFields })
			.expect(200);
	}
	return workflow;
};

const listWorkflows = async (
	filter: Record<string, unknown>,
	query: Record<string, unknown> = {},
) => {
	const response = await testServer
		.authAgentFor(owner)
		.get('/workflows')
		.query({ filter: JSON.stringify({ projectId: project.id, ...filter }), ...query })
		.expect(200);
	return response.body as { count: number; data: { name: string; resource?: string }[] };
};

const workflowNames = async (customFields: CustomFieldsFilter) =>
	(await listWorkflows({ customFields })).data.map((workflow) => workflow.name).sort();

beforeAll(async () => {
	owner = await createOwner();
	member = await createMember();
	project = await createTeamProject('Custom field filters', owner);
});

beforeEach(async () => {
	department = await defineField({
		key: 'department',
		label: 'Department',
		type: 'single-select',
		options: ['Finance', 'Sales'],
	});
	await defineField({
		key: 'region',
		label: 'Region',
		type: 'multi-select',
		options: ['EU', 'US'],
	});
	await defineField({ key: 'steward', label: 'Steward', type: 'user', appliesTo: ['workflow'] });
});

afterEach(async () => {
	await testDb.truncate([
		'WorkflowCustomFieldValue',
		'AgentCustomFieldValue',
		'CustomFieldDefinition',
		'SharedWorkflow',
		'WorkflowEntity',
		'Folder',
	]);
	await Container.get(AgentRepository).delete({});
	process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
});

afterAll(async () => {
	await testDb.truncate(['User']);
	delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
});

describe('workflow list custom field filter', () => {
	beforeEach(async () => {
		await workflowWith('finance-eu', {
			department: { label: 'Finance' },
			region: [{ label: 'EU' }, { label: 'US' }],
			steward: member.id,
		});
		await workflowWith('sales-eu', { department: { label: 'Sales' }, region: [{ label: 'EU' }] });
		await workflowWith('none');
	});

	test('a select value matches the option label without case, or the option id', async () => {
		expect(await workflowNames({ department: 'fINANCE' })).toEqual(['finance-eu']);
		expect(await workflowNames({ department: { id: optionId(department, 'Sales') } })).toEqual([
			'sales-eu',
		]);
		expect(await workflowNames({ department: 'Marketing' })).toEqual([]);
	});

	test('option IDs must be positive 32-bit integers', async () => {
		expect(
			await workflowNames({ department: { id: `0${optionId(department, 'Sales')}` } }),
		).toEqual([]);
		expect(await workflowNames({ department: { id: '2147483648' } })).toEqual([]);
	});

	test('an option ID and an identical numeric label can be filtered independently', async () => {
		const code = await defineField({
			key: 'code',
			label: 'Code',
			type: 'single-select',
			options: ['first', 'second'],
		});
		const firstId = optionId(code, 'first');
		await testServer
			.authAgentFor(owner)
			.patch(`/custom-fields/${code.id}`)
			.send({ options: [{ id: optionId(code, 'second'), label: firstId }] })
			.expect(200);
		await workflowWith('by-id', { code: { label: 'first' } });
		await workflowWith('by-label', { code: { label: firstId } });

		expect(await workflowNames({ code: firstId })).toEqual(['by-label']);
		expect(await workflowNames({ code: { id: firstId } })).toEqual(['by-id']);
	});

	test('a multi-select matches when one of its values matches', async () => {
		expect(await workflowNames({ region: 'eu' })).toEqual(['finance-eu', 'sales-eu']);
		expect(await workflowNames({ region: 'US' })).toEqual(['finance-eu']);
	});

	test('a user value matches the user id', async () => {
		expect(await workflowNames({ steward: member.id })).toEqual(['finance-eu']);
		expect(await workflowNames({ steward: owner.id })).toEqual([]);
	});

	test('all keys must match', async () => {
		expect(await workflowNames({ department: 'Sales', region: 'EU' })).toEqual(['sales-eu']);
		expect(await workflowNames({ department: 'Sales', region: 'US' })).toEqual([]);
	});

	test('an unknown key matches no workflow', async () => {
		const result = await listWorkflows({ customFields: { nope: 'x' } });
		expect(result).toEqual({ count: 0, data: [] });
	});

	test('a value of a field that no longer applies to workflows does not match', async () => {
		const team = await defineField({
			key: 'team',
			label: 'Team',
			type: 'single-select',
			options: ['Core'],
		});
		await workflowWith('core', { team: { label: 'Core' } });
		expect(await workflowNames({ team: 'Core' })).toEqual(['core']);

		await testServer
			.authAgentFor(owner)
			.patch(`/custom-fields/${team.id}`)
			.send({ appliesTo: ['agent'] })
			.expect(200);
		expect(await workflowNames({ team: 'Core' })).toEqual([]);
	});

	test('a key named constructor filters the list', async () => {
		await defineField({
			key: 'constructor',
			label: 'Builder',
			type: 'single-select',
			options: ['Finance'],
		});
		await workflowWith('built', { constructor: { label: 'Finance' } });
		expect(await workflowNames({ constructor: 'Finance' })).toEqual(['built']);
	});

	test('the count matches the filter', async () => {
		const result = await listWorkflows({ customFields: { region: 'EU' } });
		expect(result.count).toBe(2);
	});

	// The list query middleware answers each filter that is not valid with a 500.
	test('a value that is not a string is rejected', async () => {
		await testServer
			.authAgentFor(owner)
			.get('/workflows')
			.query({ filter: JSON.stringify({ customFields: { department: 1 } }) })
			.expect(500);
	});

	test('the workflows and folders list keeps folders when the filter is set', async () => {
		await createFolder(project, { name: 'folder' });

		const filtered = await listWorkflows(
			{ customFields: { region: 'EU' } },
			{ includeFolders: true },
		);
		expect(filtered.count).toBe(3);
		expect(filtered.data.map((item) => [item.resource, item.name]).sort()).toEqual([
			['folder', 'folder'],
			['workflow', 'finance-eu'],
			['workflow', 'sales-eu'],
		]);
	});

	test('with the flag off, the filter is ignored', async () => {
		delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
		const result = await listWorkflows({ customFields: { department: 'Finance' } });
		expect(result.count).toBe(3);
	});
});

describe('agent list custom field filter', () => {
	const projectAgentsUrl = () => `/projects/${project.id}/agents/v2`;

	const agentWith = async (name: string, customFields?: Record<string, unknown>) =>
		await testServer
			.authAgentFor(owner)
			.post(projectAgentsUrl())
			.send({ name, customFields })
			.expect(200);

	const agentNames = async (url: string, customFields: CustomFieldsFilter) => {
		const response = await testServer
			.authAgentFor(owner)
			.get(url)
			.query({ filter: JSON.stringify({ customFields }) })
			.expect(200);
		return (response.body.data as { name: string }[]).map((agent) => agent.name).sort();
	};

	beforeEach(async () => {
		await agentWith('finance-eu', { department: { label: 'Finance' }, region: [{ label: 'EU' }] });
		await agentWith('sales-us', { department: { label: 'Sales' }, region: [{ label: 'US' }] });
		await agentWith('none');
	});

	test.each([
		['project list', () => projectAgentsUrl()],
		['global list', () => '/agents/v2'],
		['MCP list', () => '/mcp/agents'],
	])('the %s filters by label, option id, multi-select and all keys', async (_, url) => {
		expect(await agentNames(url(), { department: 'finance' })).toEqual(['finance-eu']);
		expect(await agentNames(url(), { department: { id: optionId(department, 'Sales') } })).toEqual([
			'sales-us',
		]);
		expect(await agentNames(url(), { region: 'us' })).toEqual(['sales-us']);
		expect(await agentNames(url(), { department: 'Finance', region: 'US' })).toEqual([]);
		expect(await agentNames(url(), { nope: 'x' })).toEqual([]);
	});

	test('the n8n Chat list ignores agents that the user cannot list', async () => {
		const chatUser = await createMember();
		await linkUserToProject(chatUser, project, 'project:chatUser');
		const agentRepository = Container.get(AgentRepository);
		const agent = await agentRepository.findOneByOrFail({ name: 'finance-eu' });
		const versionId = randomUUID();
		await Container.get(AgentHistoryRepository).saveVersion(
			{
				versionId,
				agentId: agent.id,
				schema: {
					name: agent.name,
					model: 'anthropic/claude-sonnet-4-5',
					instructions: 'Help',
					integrations: [{ type: 'n8n_chat', credentialId: '' }],
				},
				tools: {},
				publishedBy: 'test',
			},
			{},
		);
		await agentRepository.update({ id: agent.id }, { activeVersionId: versionId });

		const chatList = async (user: User, customFields?: Record<string, string>) => {
			const response = await testServer
				.authAgentFor(user)
				.get('/agents/v2')
				.query({ filter: JSON.stringify({ availableInChat: true, customFields }) })
				.expect(200);
			return response.body as { count: number; data: Array<{ name: string }> };
		};

		expect((await chatList(chatUser)).data.map((item) => item.name)).toEqual(['finance-eu']);
		expect(await chatList(chatUser, {})).toMatchObject({
			count: 1,
			data: [{ name: 'finance-eu' }],
		});
		expect(await chatList(chatUser, { department: 'Finance' })).toEqual({ count: 0, data: [] });
		expect(await chatList(chatUser, { department: 'Sales' })).toEqual({ count: 0, data: [] });
		expect(
			(await chatList(owner, { department: 'Finance' })).data.map((item) => item.name),
		).toEqual(['finance-eu']);
	});

	test('with the flag off, the filter is ignored', async () => {
		delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
		expect(await agentNames(projectAgentsUrl(), { department: 'Finance' })).toHaveLength(3);
		expect(await agentNames('/mcp/agents', { department: 'Finance' })).toHaveLength(3);
	});
});
