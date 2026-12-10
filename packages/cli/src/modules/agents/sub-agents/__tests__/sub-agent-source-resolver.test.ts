import type { ToolDescriptor } from '@n8n/agents';
import { type AgentJsonConfig } from '@n8n/api-types';
import { NotFoundError, UnexpectedError, UserError } from '@n8n/errors';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AgentHistory } from '../../entities/agent-history.entity';
import type { ProjectAgent } from '../../entities/agent.entity';
import type { AgentHistoryRepository } from '../../repositories/agent-history.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import { SubAgentSourceResolver } from '../sub-agent-source-resolver';
import {
	type AgentFixtureOverrides,
	type AgentHistoryFixtureOverrides,
	createAgentSkillRefsService,
	type FakeAgentSkillRefsService,
} from '../../__tests__/test-utils/stored-agent-config';

const projectId = 'project-1';
const agentId = 'agent-1';
const versionId = 'version-1';

const runnableConfig: AgentJsonConfig = {
	name: 'Helper Agent',
	model: 'anthropic/claude-sonnet-5-5',
	credential: 'credential-1',
	instructions: 'Be useful.',
	config: {
		maxIterations: 5,
	},
	skills: [],
};

const customToolDescriptor: ToolDescriptor = {
	name: 'lookup_customer',
	description: 'Look up a customer',
	systemInstruction: null,
	inputSchema: {
		type: 'object',
		properties: {},
	},
	outputSchema: null,
	hasSuspend: false,
	hasResume: false,
	hasToMessage: false,
	requireApproval: false,
	providerOptions: null,
};

function makeAgentHistory(overrides: AgentHistoryFixtureOverrides = {}): AgentHistory {
	return {
		agentId,
		versionId,
		schema: runnableConfig,
		tools: {},
		...overrides,
	} as unknown as AgentHistory;
}

function makeAgent(overrides: AgentFixtureOverrides = {}): ProjectAgent {
	return {
		id: agentId,
		name: 'Helper Agent',
		projectId,
		versionId,
		schema: runnableConfig,
		integrations: [],
		tools: {},
		activeVersionId: versionId,
		activeVersion: makeAgentHistory(),
		...overrides,
	} as unknown as ProjectAgent;
}

describe('SubAgentSourceResolver', () => {
	let agentRepository: Mocked<AgentRepository>;
	let agentHistoryRepository: Mocked<AgentHistoryRepository>;
	let skillRefs: FakeAgentSkillRefsService;
	let resolver: SubAgentSourceResolver;

	beforeEach(() => {
		vi.clearAllMocks();
		agentRepository = mock<AgentRepository>();
		agentHistoryRepository = mock<AgentHistoryRepository>();
		skillRefs = createAgentSkillRefsService();
		resolver = new SubAgentSourceResolver(agentRepository, agentHistoryRepository, skillRefs);
	});

	it('resolves the latest draft when no version is pinned', async () => {
		const draftConfig = { ...runnableConfig, instructions: 'Use the current draft.' };
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				schema: draftConfig,
				activeVersion: makeAgentHistory({
					schema: { ...runnableConfig, instructions: 'Use the published snapshot.' },
				}),
			}),
		);

		const result = await resolver.resolveForRuntime({ agentId }, { projectId });

		expect(result.source).toEqual({
			sourceId: agentId,
			config: draftConfig,
		});
	});

	it('resolves a saved n8n agent version', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		agentHistoryRepository.findByVersionAndAgentId.mockResolvedValue(makeAgentHistory());

		await expect(
			resolver.resolveForRuntime({ agentId, versionId }, { projectId }),
		).resolves.toMatchObject({
			source: {
				sourceId: agentId,
				versionId,
				config: runnableConfig,
			},
		});
	});

	it('retains background configuration and tool bodies after a draft edit', async () => {
		skillRefs.readDraft.mockResolvedValueOnce({
			skillRefs: [{ type: 'skill', id: 'original_skill' }],
			skills: {
				original_skill: {
					name: 'Original skill',
					description: 'Original description',
					instructions: 'Original skill body',
				},
			},
		});
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				tools: {
					lookup: { descriptor: customToolDescriptor, code: 'original tool body' },
				},
			}),
		);
		const original = await resolver.resolveForRuntime({ agentId }, { projectId });
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ schema: { name: 'Incomplete draft', model: '', instructions: '' }, tools: {} }),
		);
		const resumed = await resolver.resolveForRuntime(
			{ agentId },
			{ projectId, runtimeSnapshot: JSON.stringify(original) },
		);
		expect(resumed).toEqual(original);
		const mismatchedSnapshot = resolver.resolveForRuntime(
			{ agentId },
			{
				projectId,
				runtimeSnapshot: JSON.stringify({
					...original,
					source: { ...original.source, sourceId: 'agent-2' },
				}),
			},
		);
		await expect(mismatchedSnapshot).rejects.toThrow(UserError);
		await expect(mismatchedSnapshot).rejects.toThrow(
			'Saved background task configuration does not match this agent',
		);
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);
		await expect(
			resolver.resolveForRuntime(
				{ agentId },
				{ projectId, runtimeSnapshot: JSON.stringify(original) },
			),
		).rejects.toThrow();
	});

	it.each([
		['empty snapshot', ''],
		['invalid JSON', '{'],
		['null snapshot', 'null'],
		['missing source', '{}'],
		['null source', '{"source":null}'],
		['missing source ID', JSON.stringify({ source: { config: runnableConfig } })],
		['invalid config', JSON.stringify({ source: { sourceId: agentId, config: {} } })],
	])('rejects saved background configuration with %s', async (_description, runtimeSnapshot) => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());

		const result = resolver.resolveForRuntime({ agentId }, { projectId, runtimeSnapshot });

		await expect(result).rejects.toThrow(UnexpectedError);
		await expect(result).rejects.toThrow('Invalid saved background task configuration');
	});

	it('pins a resumed version over the currently published one in production runs', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ activeVersion: makeAgentHistory({ versionId: 'version-newer' }) }),
		);
		agentHistoryRepository.findByVersionAndAgentId.mockResolvedValue(makeAgentHistory());

		await expect(
			resolver.resolveForRuntime({ agentId, versionId }, { projectId, usePublishedVersion: true }),
		).resolves.toMatchObject({
			source: { sourceId: agentId, versionId },
		});
	});

	it('rejects an archived agent on the saved configuration and pinned version paths', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		agentHistoryRepository.findByVersionAndAgentId.mockResolvedValue(makeAgentHistory());
		const original = await resolver.resolveForRuntime({ agentId }, { projectId });
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ isArchived: true }));
		const message = 'Sub-agent "Helper Agent" is archived. Restore it before delegating to it.';

		await expect(
			resolver.resolveForRuntime(
				{ agentId },
				{ projectId, runtimeSnapshot: JSON.stringify(original) },
			),
		).rejects.toThrow(message);
		await expect(resolver.resolveForRuntime({ agentId, versionId }, { projectId })).rejects.toThrow(
			message,
		);
	});

	it('resolves the published version with its assets for production runs', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				schema: { ...runnableConfig, instructions: 'Use the current draft.' },
				activeVersion: makeAgentHistory({
					schema: { ...runnableConfig, instructions: 'Use the published snapshot.' },
					tools: {
						published_tool: {
							code: 'return "published";',
							descriptor: { ...customToolDescriptor, name: 'published_tool' },
						},
					},
				}),
			}),
		);

		const result = await resolver.resolveForRuntime(
			{ agentId },
			{ projectId, usePublishedVersion: true },
		);

		expect(result.source).toEqual({
			sourceId: agentId,
			versionId,
			config: { ...runnableConfig, instructions: 'Use the published snapshot.' },
		});
		expect(result.toolCodeByName).toEqual({ published_tool: 'return "published";' });
	});

	it('rejects a never-published sub-agent in production runs', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ activeVersionId: null, activeVersion: null }),
		);

		await expect(
			resolver.resolveForRuntime({ agentId }, { projectId, usePublishedVersion: true }),
		).rejects.toThrow(
			'Sub-agent "Helper Agent" is not published. Publish it before delegating to it in a production run.',
		);
	});

	it('resolves runtime assets from the draft, not the published version', async () => {
		skillRefs.readDraft.mockResolvedValue({
			skillRefs: [{ type: 'skill', id: 'draft_skill' }],
			skills: {
				draft_skill: {
					name: 'Draft skill',
					description: 'Draft description',
					instructions: 'Draft body',
				},
			},
		});
		skillRefs.readVersion.mockResolvedValue({
			skillRefs: [{ type: 'skill', id: 'published_skill' }],
			skills: {
				published_skill: {
					name: 'Published skill',
					description: 'Published description',
					instructions: 'Published body',
				},
			},
		});
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({
				tools: {
					draft_only_tool: {
						code: 'return "draft";',
						descriptor: { ...customToolDescriptor, name: 'draft_only_tool' },
					},
				},
				activeVersion: makeAgentHistory({
					tools: {
						published_tool: {
							code: 'return "published";',
							descriptor: { ...customToolDescriptor, name: 'published_tool' },
						},
					},
				}),
			}),
		);

		await expect(resolver.resolveForRuntime({ agentId }, { projectId })).resolves.toMatchObject({
			source: {
				sourceId: agentId,
			},
			toolDescriptors: {
				draft_only_tool: { ...customToolDescriptor, name: 'draft_only_tool' },
			},
			toolCodeByName: {
				draft_only_tool: 'return "draft";',
			},
			skills: {
				draft_skill: {
					name: 'Draft skill',
					description: 'Draft description',
					instructions: 'Draft body',
				},
			},
		});
	});

	it('rejects missing or inaccessible n8n agents', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(null);

		await expect(resolver.resolveForRuntime({ agentId }, { projectId })).rejects.toThrow(
			`Agent "${agentId}" not found`,
		);
	});

	it('resolves a never-published draft', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			makeAgent({ activeVersionId: null, activeVersion: null }),
		);

		const result = await resolver.resolveForRuntime({ agentId }, { projectId });

		expect(result.source).toEqual({ sourceId: agentId, config: runnableConfig });
	});

	it('rejects a sub-agent whose draft has no schema', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ schema: null }));

		await expect(resolver.resolveForRuntime({ agentId }, { projectId })).rejects.toThrow(
			`Sub-agent "${agentId}" has no config`,
		);
	});

	it('rejects a pinned version that does not exist', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
		agentHistoryRepository.findByVersionAndAgentId.mockResolvedValue(null);

		await expect(resolver.resolveForRuntime({ agentId, versionId }, { projectId })).rejects.toThrow(
			`Version "${versionId}" not found for agent "${agentId}"`,
		);
	});

	describe('service account for log attribution', () => {
		it.each([
			{ label: 'the draft', source: { agentId }, context: { projectId } },
			{
				label: 'the published version',
				source: { agentId },
				context: { projectId, usePublishedVersion: true },
			},
			{ label: 'a pinned version', source: { agentId, versionId }, context: { projectId } },
		])('returns the service account of the agent row for $label', async ({ source, context }) => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));
			agentHistoryRepository.findByVersionAndAgentId.mockResolvedValue(makeAgentHistory());

			const result = await resolver.resolveForRuntime(source, context);

			expect(result.agentServiceAccountId).toBe('sa-1');
		});

		it('takes the service account from the live row for a saved background configuration', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent());
			const original = await resolver.resolveForRuntime({ agentId }, { projectId });
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: 'sa-1' }));

			const resumed = await resolver.resolveForRuntime(
				{ agentId },
				{ projectId, runtimeSnapshot: JSON.stringify(original) },
			);

			expect(resumed.agentServiceAccountId).toBe('sa-1');
		});

		it('returns no service account for an agent without one', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ identityId: undefined }));

			const result = await resolver.resolveForRuntime({ agentId }, { projectId });

			expect(result).not.toHaveProperty('agentServiceAccountId');
		});
	});

	describe('skill refs round trip', () => {
		const draftRefs = [
			{ type: 'skill' as const, id: 'zeta' },
			{ type: 'skill' as const, id: 'alpha', versionId: '0b2c6f1e-7d3a-4c1b-9f2e-5a6b7c8d9e0f' },
		];
		const publishedRefs = [
			{ type: 'skill' as const, id: 'mid' },
			{ type: 'skill' as const, id: 'zeta' },
		];
		const pinnedRefs = [{ type: 'skill' as const, id: 'old' }];

		beforeEach(() => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				makeAgent({
					schema: { ...runnableConfig, skills: draftRefs },
					activeVersion: makeAgentHistory({
						schema: { ...runnableConfig, skills: publishedRefs },
					}),
				}),
			);
			agentHistoryRepository.findByVersionAndAgentId.mockResolvedValue(
				makeAgentHistory({
					versionId: 'pinned-version',
					schema: { ...runnableConfig, skills: pinnedRefs },
				}),
			);
		});

		it('resolves the draft with the draft skill refs', async () => {
			const result = await resolver.resolveForRuntime({ agentId }, { projectId });

			expect(result.source.config.skills).toEqual(draftRefs);
		});

		it('resolves the published version with its skill refs', async () => {
			const result = await resolver.resolveForRuntime(
				{ agentId },
				{ projectId, usePublishedVersion: true },
			);

			expect(result.source.config.skills).toEqual(publishedRefs);
		});

		it('resolves a pinned version with its skill refs', async () => {
			const result = await resolver.resolveForRuntime(
				{ agentId, versionId: 'pinned-version' },
				{ projectId },
			);

			expect(result.source.config.skills).toEqual(pinnedRefs);
		});
	});

	describe('instance sub-agent', () => {
		// The model comes from the system agent that delegates to it.
		const instanceConfig: AgentJsonConfig = {
			name: 'Instance Helper',
			model: '',
			instructions: 'Do the task.',
			skills: [],
		};
		const instanceAgent = () =>
			makeAgent({ projectId: null, schema: instanceConfig, activeVersion: null });

		it('resolves the stored config without a model or a credential', async () => {
			agentRepository.findInstanceAgentById.mockResolvedValue(instanceAgent());

			const result = await resolver.resolveInstanceAgentForRuntime(agentId);

			expect(result.source).toEqual({ sourceId: agentId, config: instanceConfig });
			expect(agentRepository.findInstanceAgentById).toHaveBeenCalledWith(agentId);
			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		});

		it('reads a saved background configuration without a model or a credential', async () => {
			agentRepository.findInstanceAgentById.mockResolvedValue(instanceAgent());
			const saved = { ...instanceConfig, instructions: 'The version the run started with.' };

			const result = await resolver.resolveInstanceAgentForRuntime(
				agentId,
				JSON.stringify({
					source: { sourceId: agentId, config: saved },
					toolDescriptors: {},
					toolCodeByName: {},
					skills: {},
				}),
			);

			expect(result.source.config).toEqual(saved);
		});

		it('rejects a saved background configuration of another agent', async () => {
			agentRepository.findInstanceAgentById.mockResolvedValue(instanceAgent());

			await expect(
				resolver.resolveInstanceAgentForRuntime(
					agentId,
					JSON.stringify({ source: { sourceId: 'other-agent', config: instanceConfig } }),
				),
			).rejects.toThrow(UserError);
		});

		it('takes the service account from the row', async () => {
			agentRepository.findInstanceAgentById.mockResolvedValue(
				makeAgent({ projectId: null, schema: instanceConfig, identityId: 'sa-1' }),
			);

			const result = await resolver.resolveInstanceAgentForRuntime(agentId);

			expect(result.agentServiceAccountId).toBe('sa-1');
		});

		it('rejects an instance agent that does not exist', async () => {
			agentRepository.findInstanceAgentById.mockResolvedValue(null);

			await expect(resolver.resolveInstanceAgentForRuntime(agentId)).rejects.toThrow(NotFoundError);
		});

		it('rejects an instance agent without a stored config', async () => {
			agentRepository.findInstanceAgentById.mockResolvedValue(
				makeAgent({ projectId: null, schema: null, activeVersion: null }),
			);

			await expect(resolver.resolveInstanceAgentForRuntime(agentId)).rejects.toThrow(UserError);
		});

		it('is not returned by the project sub-agent path', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(null);
			agentRepository.findInstanceAgentById.mockResolvedValue(instanceAgent());

			await expect(resolver.resolveForRuntime({ agentId }, { projectId })).rejects.toThrow(
				NotFoundError,
			);
			expect(agentRepository.findInstanceAgentById).not.toHaveBeenCalled();
		});
	});

	it('rejects a resolved config that is not runnable', async () => {
		const { credential: _credential, ...invalidConfig } = runnableConfig;
		agentRepository.findByIdAndProjectId.mockResolvedValue(makeAgent({ schema: invalidConfig }));

		await expect(resolver.resolveForRuntime({ agentId }, { projectId })).rejects.toThrow(
			'Invalid sub-agent config',
		);
	});
});
