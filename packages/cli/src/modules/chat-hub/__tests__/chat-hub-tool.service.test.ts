import { NodesConfig } from '@n8n/config';
import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import type { EntityManager } from '@n8n/typeorm';
import type { INode, INodeType } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, NotFoundError } from '@n8n/errors';
import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import type { NodeTypes } from '@/node-types';
import { NodeTypesProviderMissingError, type NodeTypesProxy } from '@n8n/backend-services';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import type { ChatHubTool } from '../chat-hub-tool.entity';
import type { ChatHubToolRepository } from '../chat-hub-tool.repository';
import { ChatHubToolService } from '../chat-hub-tool.service';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

const mockDefinition: INode = {
	parameters: {
		url: 'https://example.com',
		active: true,
		options: {},
	},
	type: 'n8n-nodes-base.httpRequestTool',
	typeVersion: 4.4,
	position: [0, 0],
	id: uuid(),
	name: 'HTTP Request',
};

const mockUserId = uuid();
const mockSessionId = uuid();
const mockAgentId = uuid();

function makeTool(overrides: Partial<ChatHubTool> = {}): ChatHubTool {
	const id = overrides.id ?? uuid();
	const name = overrides.name ?? mockDefinition.name;

	// Assign onto an empty mock instead of passing overrides to mock():
	// mock(overrides) deep-wraps nested objects in proxies and mutates the
	// shared mockDefinition in place, stacking a proxy layer per call.
	return Object.assign(mock<ChatHubTool>(), {
		id,
		name,
		type: mockDefinition.type,
		typeVersion: mockDefinition.typeVersion,
		ownerId: mockUserId,
		definition: { ...mockDefinition, id, name },
		enabled: true,
		...overrides,
	});
}

describe('ChatHubToolService', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	const chatToolRepository = mock<ChatHubToolRepository>();
	const nodeTypes = mock<NodeTypesProxy>();
	const mockUser = mock<User>({ id: mockUserId });
	const mockManager = mock<EntityManager>();

	let service: ChatHubToolService;

	beforeEach(() => {
		vi.resetAllMocks();
		logger.scoped.mockReturnValue(logger);

		// withTransaction calls manager.transaction when no trx is passed
		Object.defineProperty(chatToolRepository, 'manager', { value: mockManager });
		mockManager.transaction.mockImplementation(async (fn: unknown) => {
			return await (fn as (em: EntityManager) => Promise<unknown>)(mockManager);
		});

		nodeTypes.getByNameAndVersion.mockReturnValue({
			description: { properties: [] },
		} as unknown as INodeType);

		service = new ChatHubToolService(
			logger,
			chatToolRepository,
			nodeTypes,
			new DeprecatedNodesValidationService(
				logger,
				mock<NodesConfig>({ blockDeprecated: true }),
				nodeTypes as unknown as NodeTypes,
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			),
		);
	});

	describe('getToolsByUserId', () => {
		it('should return all tools for a user', async () => {
			const tools = [makeTool(), makeTool({ id: uuid(), name: 'Test tool' })];
			chatToolRepository.getManyByUserId.mockResolvedValue(tools);

			const result = await service.getToolsByUserId(mockUserId);

			expect(chatToolRepository.getManyByUserId).toHaveBeenCalledWith(mockUserId);
			expect(result).toEqual(tools);
		});
	});

	describe('getEnabledTools', () => {
		it('should return only enabled tools', async () => {
			const tools = [makeTool()];
			chatToolRepository.getEnabledByUserId.mockResolvedValue(tools);

			const result = await service.getEnabledTools(mockUserId);

			expect(chatToolRepository.getEnabledByUserId).toHaveBeenCalledWith(mockUserId, undefined);
			expect(result).toEqual(tools);
		});
	});

	describe('getToolDefinitionsForSession', () => {
		it('should return INode definitions for a session', async () => {
			const tools = [makeTool(), makeTool({ definition: { ...mockDefinition, name: 'Test' } })];
			chatToolRepository.getToolsForSession.mockResolvedValue(tools);

			const result = await service.getToolDefinitionsForSession(mockSessionId);

			expect(chatToolRepository.getToolsForSession).toHaveBeenCalledWith(mockSessionId, undefined);
			expect(result).toEqual(tools.map((t) => t.definition));
		});

		it('should skip stored tools with unsupported expressions', async () => {
			const valid = makeTool({
				definition: { ...mockDefinition, parameters: { url: '={{ $fromAI("url") }}' } },
			});
			const invalid = makeTool({
				definition: {
					...mockDefinition,
					parameters: { url: "=$fromAI('url', '{{ $vars.anything }}')" },
				},
			});
			chatToolRepository.getToolsForSession.mockResolvedValue([valid, invalid]);

			const result = await service.getToolDefinitionsForSession(mockSessionId);

			expect(result).toEqual([valid.definition]);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping chat hub tool with unsupported expressions',
				{ toolId: invalid.id, paths: ['url'] },
			);
		});
	});

	describe('getEnabledToolDefinitions', () => {
		it('should return definitions of enabled tools and skip invalid ones', async () => {
			const valid = makeTool();
			const invalid = makeTool({
				definition: { ...mockDefinition, parameters: { url: '={{ $vars.anything }}' } },
			});
			chatToolRepository.getEnabledByUserId.mockResolvedValue([valid, invalid]);

			const result = await service.getEnabledToolDefinitions(mockUserId);

			expect(chatToolRepository.getEnabledByUserId).toHaveBeenCalledWith(mockUserId, undefined);
			expect(result).toEqual([valid.definition]);
		});
	});

	describe('getToolDefinitionsForAgent', () => {
		it('should return INode definitions for an agent', async () => {
			const tools = [makeTool()];
			chatToolRepository.getToolsForAgent.mockResolvedValue(tools);

			const result = await service.getToolDefinitionsForAgent(mockAgentId);

			expect(chatToolRepository.getToolsForAgent).toHaveBeenCalledWith(mockAgentId, undefined);
			expect(result).toEqual(tools.map((t) => t.definition));
		});

		it('should skip stored tools with unsupported expressions', async () => {
			const invalid = makeTool({
				definition: { ...mockDefinition, parameters: { url: '={{ $vars.anything }}' } },
			});
			chatToolRepository.getToolsForAgent.mockResolvedValue([invalid]);

			const result = await service.getToolDefinitionsForAgent(mockAgentId);

			expect(result).toEqual([]);
		});
	});

	describe('setSessionTools', () => {
		it('should set tools that the user owns', async () => {
			const tool = makeTool();
			chatToolRepository.getByIds.mockResolvedValue([tool]);

			await service.setSessionTools(mockSessionId, mockUserId, [tool.id]);

			expect(chatToolRepository.setSessionTools).toHaveBeenCalledWith(
				mockSessionId,
				[tool.id],
				undefined,
			);
		});

		it('should not set tools when the user does not own one of them', async () => {
			chatToolRepository.getByIds.mockResolvedValue([]);

			await expect(service.setSessionTools(mockSessionId, mockUserId, [uuid()])).rejects.toThrow(
				NotFoundError,
			);
			expect(chatToolRepository.setSessionTools).not.toHaveBeenCalled();
		});

		it('should not set tools when the user owns only some of them', async () => {
			const ownTool = makeTool();
			chatToolRepository.getByIds.mockResolvedValue([ownTool]);

			await expect(
				service.setSessionTools(mockSessionId, mockUserId, [ownTool.id, uuid()]),
			).rejects.toThrow(NotFoundError);
			expect(chatToolRepository.setSessionTools).not.toHaveBeenCalled();
		});

		it('should check and store each tool once when IDs repeat', async () => {
			const tool = makeTool();
			chatToolRepository.getByIds.mockResolvedValue([tool]);

			await service.setSessionTools(mockSessionId, mockUserId, [tool.id, tool.id]);

			expect(chatToolRepository.getByIds).toHaveBeenCalledWith([tool.id], mockUserId, undefined);
			expect(chatToolRepository.setSessionTools).toHaveBeenCalledWith(
				mockSessionId,
				[tool.id],
				undefined,
			);
		});

		it('should clear the tools without a lookup when the list is empty', async () => {
			await service.setSessionTools(mockSessionId, mockUserId, []);

			expect(chatToolRepository.getByIds).not.toHaveBeenCalled();
			expect(chatToolRepository.setSessionTools).toHaveBeenCalledWith(mockSessionId, [], undefined);
		});
	});

	describe('setAgentTools', () => {
		it('should set tools that the user owns', async () => {
			const tool = makeTool();
			chatToolRepository.getByIds.mockResolvedValue([tool]);

			await service.setAgentTools(mockAgentId, mockUserId, [tool.id]);

			expect(chatToolRepository.setAgentTools).toHaveBeenCalledWith(
				mockAgentId,
				[tool.id],
				undefined,
			);
		});

		it('should not set tools when the user does not own one of them', async () => {
			chatToolRepository.getByIds.mockResolvedValue([]);

			await expect(service.setAgentTools(mockAgentId, mockUserId, [uuid()])).rejects.toThrow(
				NotFoundError,
			);
			expect(chatToolRepository.setAgentTools).not.toHaveBeenCalled();
		});
	});

	const deprecatedCodeTool: INode = {
		...mockDefinition,
		type: '@n8n/n8n-nodes-langchain.code',
		parameters: { code: { supplyData: { code: 'return 1;' } } },
	};

	const markCodeNodeDeprecated = () => {
		nodeTypes.getByNameAndVersion.mockImplementation(
			(type) =>
				({
					description: {
						properties: [],
						deprecated: type === deprecatedCodeTool.type ? true : undefined,
					},
				}) as unknown as INodeType,
		);
	};

	describe('createTool', () => {
		it('rethrows when no node types provider is registered', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new NodeTypesProviderMissingError();
			});

			await expect(service.createTool(mockUser, { definition: mockDefinition })).rejects.toThrow(
				NodeTypesProviderMissingError,
			);
			expect(chatToolRepository.createTool).not.toHaveBeenCalled();
		});

		it('rejects a tool of a deprecated node type', async () => {
			markCodeNodeDeprecated();

			await expect(
				service.createTool(mockUser, { definition: deprecatedCodeTool }),
			).rejects.toThrow(DeprecatedNodesError);
			expect(chatToolRepository.createTool).not.toHaveBeenCalled();
		});

		it('should create a tool from the definition', async () => {
			const created = makeTool();
			chatToolRepository.createTool.mockResolvedValue(created);

			const result = await service.createTool(mockUser, { definition: mockDefinition });

			expect(chatToolRepository.createTool).toHaveBeenCalledWith({
				id: mockDefinition.id,
				name: mockDefinition.name,
				type: mockDefinition.type,
				typeVersion: mockDefinition.typeVersion,
				ownerId: mockUser.id,
				definition: mockDefinition,
				enabled: true,
			});
			expect(result).toEqual(created);
		});

		it('should default typeVersion to 1 when not provided', async () => {
			const defWithoutVersion = { ...mockDefinition, typeVersion: undefined } as unknown as INode;
			const created = makeTool();
			chatToolRepository.createTool.mockResolvedValue(created);

			await service.createTool(mockUser, { definition: defWithoutVersion });

			expect(chatToolRepository.createTool).toHaveBeenCalledWith(
				expect.objectContaining({ typeVersion: 1 }),
			);
		});

		it('should allow $fromAI-only expressions', async () => {
			const defWithFromAI: INode = {
				...mockDefinition,
				parameters: {
					...mockDefinition.parameters,
					url: '={{ $fromAI("url", "The URL to call") }}',
				},
			};
			const created = makeTool();
			chatToolRepository.createTool.mockResolvedValue(created);

			await expect(
				service.createTool(mockUser, { definition: defWithFromAI }),
			).resolves.toBeDefined();
			expect(chatToolRepository.createTool).toHaveBeenCalled();
		});

		it('should allow $fromAI-only expressions with marker comment', async () => {
			const defWithFromAI: INode = {
				...mockDefinition,
				parameters: {
					...mockDefinition.parameters,
					active: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('Active', ``, 'boolean') }}",
				},
			};
			const created = makeTool();
			chatToolRepository.createTool.mockResolvedValue(created);

			await expect(
				service.createTool(mockUser, { definition: defWithFromAI }),
			).resolves.toBeDefined();
			expect(chatToolRepository.createTool).toHaveBeenCalled();
		});

		it('should reject disallowed expressions', async () => {
			const defWithExpression: INode = {
				...mockDefinition,
				parameters: {
					url: '={{ $env.API_URL }}',
					options: {},
				},
			};

			await expect(service.createTool(mockUser, { definition: defWithExpression })).rejects.toThrow(
				BadRequestError,
			);
			expect(chatToolRepository.createTool).not.toHaveBeenCalled();
		});

		it('should allow expressions that match node description defaults', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					properties: [
						{
							displayName: 'Start',
							name: 'start',
							type: 'string',
							default: '={{ $now }}',
						},
						{
							displayName: 'End',
							name: 'end',
							type: 'string',
							default: "={{ $now.plus(1, 'hour') }}",
						},
					],
				},
			} as unknown as INodeType);

			const defWithDefaults: INode = {
				...mockDefinition,
				parameters: {
					start: '={{ $now }}',
					end: "={{ $now.plus(1, 'hour') }}",
				},
			};
			const created = makeTool();
			chatToolRepository.createTool.mockResolvedValue(created);

			await expect(
				service.createTool(mockUser, { definition: defWithDefaults }),
			).resolves.toBeDefined();
			expect(chatToolRepository.createTool).toHaveBeenCalled();
		});

		it('should still reject arbitrary expressions even when some defaults are allowed', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					properties: [
						{
							displayName: 'Start',
							name: 'start',
							type: 'string',
							default: '={{ $now }}',
						},
					],
				},
			} as unknown as INodeType);

			const defWithMixed: INode = {
				...mockDefinition,
				parameters: {
					start: '={{ $now }}',
					secret: '={{ $env.SECRET }}',
				},
			};

			await expect(service.createTool(mockUser, { definition: defWithMixed })).rejects.toThrow(
				BadRequestError,
			);
			expect(chatToolRepository.createTool).not.toHaveBeenCalled();
		});

		it('should fall back to strict validation when node type lookup fails', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new Error('Node type not found');
			});

			const defWithExpression: INode = {
				...mockDefinition,
				parameters: {
					start: '={{ $now }}',
				},
			};

			await expect(service.createTool(mockUser, { definition: defWithExpression })).rejects.toThrow(
				BadRequestError,
			);
			expect(chatToolRepository.createTool).not.toHaveBeenCalled();
		});
	});

	describe('updateTool', () => {
		it('rejects changing a tool of a deprecated node type', async () => {
			markCodeNodeDeprecated();
			chatToolRepository.getOneById.mockResolvedValue(makeTool({ definition: deprecatedCodeTool }));

			await expect(
				service.updateTool('tool-1', mockUser, {
					definition: { ...deprecatedCodeTool, name: 'Renamed tool' },
				}),
			).rejects.toThrow(DeprecatedNodesError);
			expect(chatToolRepository.updateTool).not.toHaveBeenCalled();
		});

		it('rejects enabling a stored tool of a deprecated node type', async () => {
			markCodeNodeDeprecated();
			chatToolRepository.getOneById.mockResolvedValue(
				makeTool({ definition: deprecatedCodeTool, enabled: false }),
			);

			await expect(service.updateTool('tool-1', mockUser, { enabled: true })).rejects.toThrow(
				DeprecatedNodesError,
			);
			expect(chatToolRepository.updateTool).not.toHaveBeenCalled();
		});

		it('allows disabling a stored tool of a deprecated node type', async () => {
			markCodeNodeDeprecated();
			chatToolRepository.getOneById.mockResolvedValue(makeTool({ definition: deprecatedCodeTool }));
			chatToolRepository.updateTool.mockResolvedValue(makeTool({ enabled: false }));

			await service.updateTool('tool-1', mockUser, { enabled: false });

			expect(chatToolRepository.updateTool).toHaveBeenCalled();
		});

		it('rejects enabling a stored tool with unsupported expressions', async () => {
			chatToolRepository.getOneById.mockResolvedValue(
				makeTool({
					definition: { ...mockDefinition, parameters: { url: '={{ $vars.anything }}' } },
					enabled: false,
				}),
			);

			await expect(service.updateTool('tool-1', mockUser, { enabled: true })).rejects.toThrow(
				BadRequestError,
			);
			expect(chatToolRepository.updateTool).not.toHaveBeenCalled();
		});

		it('allows disabling a stored tool with unsupported expressions', async () => {
			chatToolRepository.getOneById.mockResolvedValue(
				makeTool({
					definition: { ...mockDefinition, parameters: { url: '={{ $vars.anything }}' } },
				}),
			);
			chatToolRepository.updateTool.mockResolvedValue(makeTool({ enabled: false }));

			await service.updateTool('tool-1', mockUser, { enabled: false });

			expect(chatToolRepository.updateTool).toHaveBeenCalled();
		});

		it('should update tool definition and denormalized fields', async () => {
			const existingTool = makeTool();
			const updatedDef: INode = { ...mockDefinition, name: 'Updated Tool' };
			const updatedTool = makeTool({ name: 'Updated Tool', definition: updatedDef });

			chatToolRepository.getOneById.mockResolvedValue(existingTool);
			chatToolRepository.updateTool.mockResolvedValue(updatedTool);

			const result = await service.updateTool(existingTool.id, mockUser, {
				definition: updatedDef,
			});

			expect(chatToolRepository.getOneById).toHaveBeenCalledWith(
				existingTool.id,
				mockUser.id,
				mockManager,
			);
			expect(chatToolRepository.updateTool).toHaveBeenCalledWith(
				existingTool.id,
				{
					definition: updatedDef,
					name: 'Updated Tool',
					type: updatedDef.type,
					typeVersion: updatedDef.typeVersion,
				},
				mockManager,
			);
			expect(result).toEqual(updatedTool);
		});

		it('should update only the enabled flag when no definition provided', async () => {
			const existingTool = makeTool();
			const updatedTool = makeTool({ enabled: false });

			chatToolRepository.getOneById.mockResolvedValue(existingTool);
			chatToolRepository.updateTool.mockResolvedValue(updatedTool);

			const result = await service.updateTool(existingTool.id, mockUser, { enabled: false });

			expect(chatToolRepository.updateTool).toHaveBeenCalledWith(
				existingTool.id,
				{ enabled: false },
				mockManager,
			);
			expect(result).toEqual(updatedTool);
		});

		it('should throw NotFoundError when tool does not exist', async () => {
			chatToolRepository.getOneById.mockResolvedValue(null);
			const nonexistentId = uuid();

			await expect(service.updateTool(nonexistentId, mockUser, { enabled: false })).rejects.toThrow(
				NotFoundError,
			);

			expect(chatToolRepository.updateTool).not.toHaveBeenCalled();
		});

		it('should reject disallowed expressions in definition update', async () => {
			const existingTool = makeTool();
			chatToolRepository.getOneById.mockResolvedValue(existingTool);

			const defWithExpression: INode = {
				...mockDefinition,
				parameters: {
					...mockDefinition.parameters,
					url: '={{ $json.url }}',
				},
			};

			await expect(
				service.updateTool(existingTool.id, mockUser, { definition: defWithExpression }),
			).rejects.toThrow(BadRequestError);

			expect(chatToolRepository.updateTool).not.toHaveBeenCalled();
		});

		it('should allow updates without definition (e.g. enabled-only)', async () => {
			const existingTool = makeTool();
			const updatedTool = makeTool({ enabled: false });

			chatToolRepository.getOneById.mockResolvedValue(existingTool);
			chatToolRepository.updateTool.mockResolvedValue(updatedTool);

			await expect(
				service.updateTool(existingTool.id, mockUser, { enabled: false }),
			).resolves.toBeDefined();
		});
	});

	describe('deleteTool', () => {
		it('should delete an existing tool', async () => {
			const existingTool = makeTool();
			chatToolRepository.getOneById.mockResolvedValue(existingTool);

			await service.deleteTool(existingTool.id, mockUser.id);

			expect(chatToolRepository.getOneById).toHaveBeenCalledWith(
				existingTool.id,
				mockUser.id,
				mockManager,
			);
			expect(chatToolRepository.deleteTool).toHaveBeenCalledWith(existingTool.id, mockManager);
		});

		it('should throw NotFoundError when tool does not exist', async () => {
			chatToolRepository.getOneById.mockResolvedValue(null);
			const nonexistentId = uuid();

			await expect(service.deleteTool(nonexistentId, mockUser.id)).rejects.toThrow(NotFoundError);

			expect(chatToolRepository.deleteTool).not.toHaveBeenCalled();
		});
	});

	describe('toDto', () => {
		it('should convert a tool entity to a DTO', () => {
			const tool = makeTool();

			const dto = ChatHubToolService.toDto(tool);

			expect(dto).toEqual({
				definition: tool.definition,
				enabled: tool.enabled,
			});
		});
	});
});
