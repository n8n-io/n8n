import {
	ChatHubConversationModel,
	ChatSessionId,
	PROVIDER_CREDENTIAL_TYPE_MAP,
	type ChatHubBaseLLMModel,
	type ChatProviderSettingsDto,
	type ChatHubAgentKnowledgeItem,
	type ChatHubDroppedTools,
	type PolicyViolation,
	isChatHubToolTypeAllowed,
	POLICY_VIOLATION_KIND,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { WorkflowVersionedSettingsService } from '@n8n/backend-services';
import {
	DEFAULT_CONTEXT_WINDOW_LENGTH,
	EMBEDDINGS_NODE_TYPE_MAP,
	parseMessage,
	collectChatArtifacts,
} from '@n8n/chat-hub';
import type { OperationContext } from '@n8n/db';
import {
	SharedWorkflow,
	SharedWorkflowRepository,
	User,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { EntityManager } from '@n8n/typeorm';
import { DateTime } from 'luxon';
import { Cipher } from 'n8n-core';
import {
	CHAT_NODE_TYPE,
	AGENT_LANGCHAIN_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	createRunExecutionData,
	getHighlightedInputKey,
	HIGHLIGHTED_SESSION_KEY,
	DOCUMENT_DEFAULT_DATA_LOADER_NODE_TYPE,
	IConnections,
	IExecuteData,
	INode,
	INodeCredentials,
	IRunExecutionData,
	IWorkflowBase,
	MEMORY_BUFFER_WINDOW_NODE_TYPE,
	MEMORY_MANAGER_NODE_TYPE,
	MERGE_NODE_TYPE,
	NodeConnectionTypes,
	type IBinaryData,
	type NodeParameterValueType,
} from 'n8n-workflow';
import { v4 as uuidv4 } from 'uuid';

import { BadRequestError, OperationalError } from '@n8n/errors';
import type { UserLike } from '@/types/user-like.types';
import { hasCheckErrors, PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { ChatHubAgentRepository } from './chat-hub-agent.repository';
import { ChatHubCredentialsService } from './chat-hub-credentials.service';
import { CHATHUB_EXTRACTOR_NAME, ChatHubAuthenticationMetadata } from './chat-hub-extractor';
import { ChatHubMessage } from './chat-hub-message.entity';
import { ChatHubToolService } from './chat-hub-tool.service';
import { ChatHubAttachmentService } from './chat-hub.attachment.service';
import {
	CHAT_TRIGGER_NODE_MIN_VERSION,
	getModelMetadata,
	NODE_NAMES,
	PROVIDER_NODE_TYPE_MAP,
	SUPPORTED_RESPONSE_MODES,
	TOOLS_AGENT_NODE_MIN_VERSION,
	type ChatHubInputModality,
	type InternalModelMetadata,
} from './chat-hub.constants';
import { ChatHubSettingsService } from './chat-hub.settings.service';
import {
	chatTriggerParamsShape,
	MessageRecord,
	PreparedChatWorkflow,
	type ContentBlock,
	type ChatTriggerResponseMode,
	type SemanticSearchOptions,
} from './chat-hub.types';
import { getMaxContextWindowTokens } from './context-limits';
import { inE2ETests } from '../../constants';

@Service()
export class ChatHubWorkflowService {
	constructor(
		private readonly logger: Logger,
		private readonly workflowRepository: WorkflowRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly chatHubAttachmentService: ChatHubAttachmentService,
		private readonly chatHubAgentRepository: ChatHubAgentRepository,
		private readonly chatHubSettingsService: ChatHubSettingsService,
		private readonly chatHubCredentialsService: ChatHubCredentialsService,
		private readonly chatHubToolService: ChatHubToolService,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly cipher: Cipher,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly deprecatedNodesValidationService: DeprecatedNodesValidationService,
		private readonly workflowVersionedSettings: WorkflowVersionedSettingsService,
	) {
		this.logger = this.logger.scoped('chat-hub');
	}

	async deleteChatWorkflow(workflowId: string): Promise<void> {
		if (process.env.N8N_SKIP_CHAT_WORKFLOW_CLEANUP !== 'true') {
			await this.workflowRepository.delete(workflowId);
		}
	}

	async createChatWorkflow(
		userId: string,
		sessionId: ChatSessionId,
		projectId: string,
		history: ChatHubMessage[],
		humanMessage: string,
		attachments: IBinaryData[],
		credentials: INodeCredentials,
		model: ChatHubBaseLLMModel,
		systemMessage: string | undefined,
		tools: INode[],
		timeZone: string,
		vectorStoreSearch: { agentId: string; options: SemanticSearchOptions } | null,
		executionMetadata: ChatHubAuthenticationMetadata,
		ctx: OperationContext = {},
		providerSettings?: ChatProviderSettingsDto,
	): Promise<{
		workflowData: IWorkflowBase;
		executionData: IRunExecutionData;
		responseMode: ChatTriggerResponseMode;
	}> {
		this.logger.debug(
			`Creating chat workflow for user ${userId} and session ${sessionId}, provider ${model.provider}`,
		);

		const { nodes, connections, executionData } = await this.buildChatWorkflow({
			userId,
			sessionId,
			history,
			humanMessage,
			attachments,
			credentials,
			model,
			systemMessage: systemMessage ?? this.getBaseSystemMessage(history, timeZone),
			tools,
			vectorStoreSearch,
			executionMetadata,
			providerSettings,
		});

		const newWorkflow = new WorkflowEntity();

		// Chat workflows are created as archived to hide them
		// from the user by default while they are being run.
		newWorkflow.isArchived = true;

		newWorkflow.versionId = uuidv4();
		newWorkflow.name = `Chat ${sessionId}`;
		// oxlint-disable-next-line typescript/no-deprecated
		newWorkflow.active = false;
		newWorkflow.activeVersionId = null;
		newWorkflow.nodes = nodes;
		newWorkflow.connections = connections;
		newWorkflow.settings = {
			executionOrder: 'v1',
		};

		const cleared = await this.enforceChatWorkflowSave(newWorkflow, projectId, { id: userId });

		return await this.workflowRepository.runInTransaction(
			{ ...ctx, policyCleared: cleared },
			async (em, txCtx) => {
				const workflow = await this.workflowRepository.createContent(newWorkflow, txCtx);

				await em.save<SharedWorkflow>(
					this.sharedWorkflowRepository.create({
						role: 'workflow:owner',
						projectId,
						workflow,
					}),
				);

				return {
					workflowData: workflow,
					executionData,
					responseMode: 'streaming' as const,
				};
			},
		);
	}

	/**
	 * Chat workflows are system-generated but policed like any other: the nodes are real, so a
	 * blocked node type has to block the run rather than reach the engine.
	 */
	private async enforceChatWorkflowSave(
		workflow: WorkflowEntity,
		projectId: string,
		user: UserLike,
	) {
		this.deprecatedNodesValidationService.validateOnCreate(workflow.nodes, workflow.id);

		return await this.policyEnforcementService.enforceWorkflowSave(
			{
				workflow: { id: workflow.id ?? null, name: workflow.name, nodes: workflow.nodes },
				storedWorkflow: null,
				projectId,
			},
			{ kind: 'user', user },
		);
	}

	async createTitleGenerationWorkflow(
		userId: string,
		sessionId: ChatSessionId,
		projectId: string,
		humanMessage: string,
		attachments: IBinaryData[],
		credentials: INodeCredentials,
		model: ChatHubConversationModel,
		ctx: OperationContext = {},
		providerSettings?: ChatProviderSettingsDto,
	): Promise<{ workflowData: IWorkflowBase; executionData: IRunExecutionData }> {
		this.logger.debug(
			`Creating title generation workflow for user ${userId} and session ${sessionId}, provider ${model.provider}`,
		);

		const { nodes, connections, executionData } = this.buildTitleGenerationWorkflow(
			userId,
			sessionId,
			credentials,
			model,
			humanMessage,
			attachments,
			providerSettings,
		);

		const newWorkflow = new WorkflowEntity();

		// Chat workflows are created as archived to hide them
		// from the user by default while they are being run.
		newWorkflow.isArchived = true;

		newWorkflow.versionId = uuidv4();
		newWorkflow.name = `Chat ${sessionId} (Title Generation)`;
		// oxlint-disable-next-line typescript/no-deprecated
		newWorkflow.active = false;
		newWorkflow.activeVersionId = null;
		newWorkflow.nodes = nodes;
		newWorkflow.connections = connections;
		newWorkflow.settings = {
			executionOrder: 'v1',
			// Ensure chat workflows save data on successful executions regardless of instance settings
			// This is done to ensure generated title can be read after execution.
			saveDataSuccessExecution: 'all',
		};

		const cleared = await this.enforceChatWorkflowSave(newWorkflow, projectId, { id: userId });

		return await this.workflowRepository.runInTransaction(
			{ ...ctx, policyCleared: cleared },
			async (em, txCtx) => {
				const workflow = await this.workflowRepository.createContent(newWorkflow, txCtx);

				await em.save<SharedWorkflow>(
					this.sharedWorkflowRepository.create({
						role: 'workflow:owner',
						projectId,
						workflow,
					}),
				);

				return {
					workflowData: workflow,
					executionData,
				};
			},
		);
	}

	/**
	 * Parses input modalities from chat trigger options
	 * Converts MIME types string to ChatHubInputModality array
	 */
	parseInputModalities(options?: {
		allowFileUploads?: boolean;
		allowedFilesMimeTypes?: string;
	}): ChatHubInputModality[] {
		const allowFileUploads = options?.allowFileUploads ?? false;
		const allowedFilesMimeTypes = options?.allowedFilesMimeTypes;

		if (!allowFileUploads) {
			return ['text'];
		}

		if (!allowedFilesMimeTypes || this.allowsAllMimeTypes(allowedFilesMimeTypes)) {
			return ['text', 'image', 'audio', 'video', 'file'];
		}

		const mimeTypes = allowedFilesMimeTypes.split(',').map((type) => type.trim());
		const modalities = new Set<ChatHubInputModality>(['text']);

		for (const mimeType of mimeTypes) {
			modalities.add(this.getMimeTypeModality(mimeType));
		}

		return Array.from(modalities);
	}

	/**
	 * Resolves the allowed MIME types string for the chat hub API from chat trigger options.
	 * Returns the MIME types string to be used as the `accept` attribute on the file input.
	 */
	resolveAllowedMimeTypes(options?: {
		allowFileUploads?: boolean;
		allowedFilesMimeTypes?: string;
	}): string {
		if (!options?.allowFileUploads) {
			return '';
		}

		const allowedFilesMimeTypes = options.allowedFilesMimeTypes;
		if (!allowedFilesMimeTypes || this.allowsAllMimeTypes(allowedFilesMimeTypes)) {
			return '*/*';
		}

		return allowedFilesMimeTypes;
	}

	private allowsAllMimeTypes(allowedFilesMimeTypes: string): boolean {
		return allowedFilesMimeTypes
			.split(',')
			.some((mimeType) => mimeType.trim() === '*' || mimeType.trim() === '*/*');
	}

	/**
	 * Resolves the attachment policy from a workflow's nodes by finding the
	 * chat trigger and extracting file upload settings.
	 */
	resolveWorkflowAttachmentPolicy(nodes: INode[]) {
		const chatTrigger = nodes.find((node) => node.type === CHAT_TRIGGER_NODE_TYPE);
		const chatTriggerParams = chatTriggerParamsShape.safeParse(chatTrigger?.parameters).data;
		const allowFileUploads = chatTriggerParams?.options?.allowFileUploads ?? false;

		return {
			allowFileUploads,
			allowedFilesMimeTypes: this.resolveAllowedMimeTypes(chatTriggerParams?.options),
		};
	}

	/**
	 * Resolves the attachment upload policy for the given model.
	 * Used to validate attachments before storage.
	 */
	async getAttachmentPolicy(
		model: ChatHubConversationModel,
		user: User,
		trx: EntityManager,
		manual?: boolean,
	): Promise<{ allowFileUploads: boolean; allowedFilesMimeTypes: string }> {
		if (model.provider === 'n8n') {
			const workflow = await this.workflowFinderService.findWorkflowForUser(
				model.workflowId,
				user,
				manual ? ['workflow:execute'] : ['workflow:execute-chat'],
				{ includeTags: false, includeParentFolder: false, includeActiveVersion: !manual, em: trx },
			);

			if (manual) {
				if (!workflow) throw new BadRequestError('Workflow not found');
				return this.resolveWorkflowAttachmentPolicy(workflow.nodes);
			}

			if (!workflow?.activeVersion) {
				throw new BadRequestError('Workflow not found');
			}

			return this.resolveWorkflowAttachmentPolicy(workflow.activeVersion.nodes);
		}

		if (model.provider === 'custom-agent') {
			const agent = await this.chatHubAgentRepository.getOneById(model.agentId, user.id, trx);

			if (!agent?.provider || !agent.model) {
				throw new BadRequestError('Agent not found or has no model configured');
			}

			const metadata = getModelMetadata(agent.provider, agent.model);
			return {
				allowFileUploads: metadata.allowFileUploads,
				allowedFilesMimeTypes: metadata.allowedFilesMimeTypes,
			};
		}

		const metadata = getModelMetadata(model.provider, model.model);
		return {
			allowFileUploads: metadata.allowFileUploads,
			allowedFilesMimeTypes: metadata.allowedFilesMimeTypes,
		};
	}

	private getUniqueNodeName(originalName: string, existingNames: Set<string>): string {
		if (!existingNames.has(originalName)) {
			return originalName;
		}

		let index = 1;
		let uniqueName = `${originalName}${index}`;

		while (existingNames.has(uniqueName)) {
			index++;
			uniqueName = `${originalName}${index}`;
		}

		return uniqueName;
	}

	private async buildChatWorkflow({
		userId,
		sessionId,
		history,
		humanMessage,
		attachments,
		credentials,
		model,
		systemMessage,
		tools,
		vectorStoreSearch,
		executionMetadata,
		providerSettings,
	}: {
		userId: string;
		sessionId: ChatSessionId;
		history: ChatHubMessage[];
		humanMessage: string;
		attachments: IBinaryData[];
		credentials: INodeCredentials;
		model: ChatHubBaseLLMModel;
		systemMessage: string;
		tools: INode[];
		vectorStoreSearch: { agentId: string; options: SemanticSearchOptions } | null;
		executionMetadata: ChatHubAuthenticationMetadata;
		providerSettings?: ChatProviderSettingsDto;
	}) {
		const chatTriggerNode = this.buildChatTriggerNode();
		const toolsAgentNode = this.buildToolsAgentNode(model, systemMessage);
		const modelNode = this.buildModelNode(credentials, model, providerSettings);
		const memoryNode = this.buildMemoryNode(
			providerSettings?.contextWindowLength ?? DEFAULT_CONTEXT_WINDOW_LENGTH,
		);
		const restoreMemoryNode = await this.buildRestoreMemoryNode(history, model);
		const clearMemoryNode = this.buildClearMemoryNode();
		const mergeNode = this.buildMergeNode();

		const nodes: INode[] = [
			chatTriggerNode,
			toolsAgentNode,
			modelNode,
			memoryNode,
			restoreMemoryNode,
			clearMemoryNode,
			mergeNode,
			...(vectorStoreSearch
				? this.buildVectorStoreNodes(vectorStoreSearch.agentId, vectorStoreSearch.options)
				: []),
		];

		const nodeNames = new Set(nodes.map((node) => node.name));
		const distinctTools = tools.map((tool, i) => {
			// Spread out the tool nodes so that they don't overlap on the canvas
			const position: [number, number] = [
				700 + Math.floor(i / 3) * 60 + (i % 3) * 120,
				300 + Math.floor(i / 3) * 120 - (i % 3) * 30,
			];

			const name = this.getUniqueNodeName(tool.name, nodeNames);
			nodeNames.add(name);

			return {
				...tool,
				name,
				position,
			};
		});

		nodes.push.apply(nodes, distinctTools);

		const connections: IConnections = {
			[NODE_NAMES.CHAT_TRIGGER]: {
				[NodeConnectionTypes.Main]: [
					[
						{ node: NODE_NAMES.RESTORE_CHAT_MEMORY, type: NodeConnectionTypes.Main, index: 0 },
						{ node: NODE_NAMES.MERGE, type: NodeConnectionTypes.Main, index: 0 },
					],
				],
			},
			[NODE_NAMES.RESTORE_CHAT_MEMORY]: {
				[NodeConnectionTypes.Main]: [
					[{ node: NODE_NAMES.MERGE, type: NodeConnectionTypes.Main, index: 1 }],
				],
			},
			[NODE_NAMES.MERGE]: {
				[NodeConnectionTypes.Main]: [
					[{ node: NODE_NAMES.REPLY_AGENT, type: NodeConnectionTypes.Main, index: 0 }],
				],
			},
			[NODE_NAMES.CHAT_MODEL]: {
				[NodeConnectionTypes.AiLanguageModel]: [
					[{ node: NODE_NAMES.REPLY_AGENT, type: NodeConnectionTypes.AiLanguageModel, index: 0 }],
				],
			},
			[NODE_NAMES.MEMORY]: {
				[NodeConnectionTypes.AiMemory]: [
					[
						{ node: NODE_NAMES.REPLY_AGENT, type: NodeConnectionTypes.AiMemory, index: 0 },
						{ node: NODE_NAMES.RESTORE_CHAT_MEMORY, type: NodeConnectionTypes.AiMemory, index: 0 },
						{ node: NODE_NAMES.CLEAR_CHAT_MEMORY, type: NodeConnectionTypes.AiMemory, index: 0 },
					],
				],
			},
			[NODE_NAMES.REPLY_AGENT]: {
				[NodeConnectionTypes.Main]: [
					[
						{
							node: NODE_NAMES.CLEAR_CHAT_MEMORY,
							type: NodeConnectionTypes.Main,
							index: 0,
						},
					],
				],
			},
			...distinctTools.reduce<IConnections>((acc, tool) => {
				acc[tool.name] = {
					[NodeConnectionTypes.AiTool]: [
						[
							{
								node: NODE_NAMES.REPLY_AGENT,
								type: NodeConnectionTypes.AiTool,
								index: 0,
							},
						],
					],
				};

				return acc;
			}, {}),
			...(vectorStoreSearch
				? {
						[NODE_NAMES.EMBEDDINGS_MODEL]: {
							[NodeConnectionTypes.AiEmbedding]: [
								[
									{
										node: NODE_NAMES.VECTOR_STORE,
										type: NodeConnectionTypes.AiEmbedding,
										index: 0,
									},
								],
							],
						},
						[NODE_NAMES.VECTOR_STORE]: {
							[NodeConnectionTypes.AiTool]: [
								[
									{
										node: NODE_NAMES.REPLY_AGENT,
										type: NodeConnectionTypes.AiTool,
										index: 0,
									},
								],
							],
						},
					}
				: {}),
		};

		const nodeExecutionStack = await this.prepareExecutionData(
			chatTriggerNode,
			sessionId,
			humanMessage,
			attachments,
			executionMetadata,
		);

		const executionData = createRunExecutionData({
			binaryDataAccess: attachments.flatMap(({ id }) => (id ? [id] : [])),
			executionData: {
				nodeExecutionStack,
			},
			resultData: {
				metadata: ChatHubWorkflowService.buildHighlightedDataMetadata(
					chatTriggerNode.name,
					humanMessage,
					sessionId,
				),
			},
			manualData: {
				userId,
			},
		});

		return { nodes, connections, executionData };
	}

	private buildTitleGenerationWorkflow(
		userId: string,
		sessionId: ChatSessionId,
		credentials: INodeCredentials,
		model: ChatHubConversationModel,
		humanMessage: string,
		attachments: IBinaryData[],
		providerSettings?: ChatProviderSettingsDto,
	) {
		const chatTriggerNode = this.buildChatTriggerNode();
		const titleGeneratorAgentNode = this.buildTitleGeneratorAgentNode(humanMessage, attachments);
		const modelNode = this.buildModelNode(credentials, model, providerSettings);

		const nodes: INode[] = [chatTriggerNode, titleGeneratorAgentNode, modelNode];

		const connections: IConnections = {
			[NODE_NAMES.CHAT_TRIGGER]: {
				[NodeConnectionTypes.Main]: [
					[{ node: NODE_NAMES.TITLE_GENERATOR_AGENT, type: NodeConnectionTypes.Main, index: 0 }],
				],
			},
			[NODE_NAMES.CHAT_MODEL]: {
				[NodeConnectionTypes.AiLanguageModel]: [
					[
						{
							node: NODE_NAMES.TITLE_GENERATOR_AGENT,
							type: NodeConnectionTypes.AiLanguageModel,
							index: 0,
						},
					],
				],
			},
		};

		const nodeExecutionStack: IExecuteData[] = [
			{
				node: chatTriggerNode,
				data: {
					[NodeConnectionTypes.Main]: [
						[
							{
								json: {
									sessionId,
									action: 'sendMessage',
									chatInput: humanMessage,
								},
							},
						],
					],
				},
				source: null,
			},
		];

		const executionData = createRunExecutionData({
			executionData: {
				nodeExecutionStack,
			},
			manualData: {
				userId,
			},
		});
		return { nodes, connections, executionData };
	}

	private buildChatTriggerNode(): INode {
		return {
			parameters: {},
			type: CHAT_TRIGGER_NODE_TYPE,
			typeVersion: 1.4,
			position: [-448, -112],
			id: uuidv4(),
			name: NODE_NAMES.CHAT_TRIGGER,
			webhookId: uuidv4(),
		};
	}

	getSystemMessageMetadata(timeZone: string) {
		if (inE2ETests) {
			return '__e2e_system_prompt_placeholder__';
		}

		const now = DateTime.now();
		const isoTime = now.setZone(timeZone).toISO({ includeOffset: true });

		return `
# Current Date and Time

The user's current local date and time is: ${isoTime} (timezone: ${timeZone}).
When you need to reference "now", use this date and time.

# Output Capabilities

## Multimedia Generation

You are allowed to describe, explain and analyze provided multimedia data if you're capable of, but not allowed to create, generate, edit, or display images, videos, or other non-text content.
If the user asks you to generate or edit an image (or other media), explain that you are not able to do that and, if helpful, describe in words what the image could look like or how they could create it using external tools.

## Document Generation

You can create and edit documents for the user using special XML-like commands. When you use these commands, documents appear in a side panel next to this chat where users can view them in real-time. You can create multiple documents in a conversation, and users can switch between them using a dropdown selector.

Write these commands DIRECTLY in your response - do NOT wrap them in code fences or backticks.

### Creating a Document

To create a new document, include this command directly in your response:

<command:artifact-create>
<title>Document Title</title>
<type>md</type>
<content>
Document content here...
</content>
</command:artifact-create>

The type can be:
- html for HTML documents
- md for Markdown documents
- A code language like typescript, python, json, etc. for code files

Example response:
"I'll create an RFC document for you.

<command:artifact-create>
<title>RFC: New Feature</title>
<type>md</type>
<content>
# RFC: New Feature

## Summary
This feature will...
</content>
</command:artifact-create>

I've created the RFC above. Let me know if you'd like any changes!"

### Editing a Document

To make targeted edits to a document, you must specify the exact title of the document you want to edit:

<command:artifact-edit>
<title>Document Title</title>
<oldString>text to find</oldString>
<newString>replacement text</newString>
<replaceAll>false</replaceAll>
</command:artifact-edit>

- <title> is required and must match the exact title of an existing document.
- Set replaceAll to true to replace all occurrences, or false to replace only the first occurrence.
- If the document title doesn't exist, the edit command will be ignored.

IMPORTANT:
- Write these commands directly in your response text, NOT inside code blocks or fences.
- ALWAYS include conversational text before and/or after document commands. Never send a message with only commands and no explanation.
`;
	}

	private getBaseSystemMessage(history: ChatHubMessage[], timeZone: string) {
		const artifactContext = this.buildArtifactContext(history);

		return `You are a helpful assistant.

${this.getSystemMessageMetadata(timeZone) + artifactContext}`;
	}

	private buildToolsAgentNode(
		model: ChatHubConversationModel,
		systemMessage: string,
		enableStreaming = true,
	): INode {
		return {
			parameters: {
				promptType: 'define',
				text: `={{ $('${NODE_NAMES.CHAT_TRIGGER}').item.json.chatInput }}`,
				options: {
					enableStreaming,
					maxTokensFromMemory:
						model.provider !== 'n8n' && model.provider !== 'custom-agent'
							? getMaxContextWindowTokens(model.provider, model.model)
							: undefined,
					systemMessage,
				},
			},
			type: AGENT_LANGCHAIN_NODE_TYPE,
			typeVersion: 3,
			position: [608, 0],
			id: uuidv4(),
			name: NODE_NAMES.REPLY_AGENT,
		};
	}

	private buildModelNode(
		credentials: INodeCredentials,
		conversationModel: ChatHubConversationModel,
		providerSettings?: ChatProviderSettingsDto,
	): INode {
		if (conversationModel.provider === 'n8n' || conversationModel.provider === 'custom-agent') {
			throw new OperationalError('Custom agent workflows do not require a model node');
		}

		const { provider, model } = conversationModel;
		const common = {
			position: [608, 304] satisfies [number, number],
			id: uuidv4(),
			name: NODE_NAMES.CHAT_MODEL,
			credentials,
			type: PROVIDER_NODE_TYPE_MAP[provider].name,
			typeVersion: PROVIDER_NODE_TYPE_MAP[provider].version,
		};

		switch (provider) {
			case 'openai':
				return {
					...common,
					parameters: {
						model: { __rl: true, mode: 'id', value: model },
						options: {
							textFormat: {
								textOptions: {
									type: 'text',
								},
							},
						},
						...(providerSettings?.responsesApiEnabled === false
							? { responsesApiEnabled: false }
							: {}),
					},
				};
			case 'anthropic':
				return {
					...common,
					parameters: {
						model: {
							__rl: true,
							mode: 'id',
							value: model,
							cachedResultName: model,
						},
						options: {},
					},
				};
			case 'google':
				return {
					...common,
					parameters: {
						model: { __rl: true, mode: 'id', value: model },
						options: {},
					},
				};
			case 'azureOpenAi':
			case 'azureEntraId':
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			case 'ollama': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'awsBedrock': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'vercelAiGateway': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'xAiGrok': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'groq': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'openRouter': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'deepSeek': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'cohere': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'mistralCloud': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			case 'nvidia': {
				return {
					...common,
					parameters: {
						model,
						options: {},
					},
				};
			}
			default:
				throw new OperationalError('Unsupported model provider');
		}
	}

	private buildMemoryNode(contextWindowLength: number): INode {
		return {
			parameters: {
				sessionIdType: 'customKey',
				sessionKey: `={{ $('${NODE_NAMES.CHAT_TRIGGER}').item.json.sessionId }}`,
				contextWindowLength,
			},
			type: MEMORY_BUFFER_WINDOW_NODE_TYPE,
			typeVersion: 1.3,
			position: [224, 304],
			id: uuidv4(),
			name: NODE_NAMES.MEMORY,
		};
	}

	private async buildRestoreMemoryNode(
		history: ChatHubMessage[],
		model: ChatHubBaseLLMModel,
	): Promise<INode> {
		const messageValues = await this.buildMessageValuesWithAttachments(history, model);

		return {
			parameters: {
				mode: 'insert',
				insertMode: 'override',
				messages: {
					messageValues: messageValues as unknown as NodeParameterValueType,
				},
			},
			type: MEMORY_MANAGER_NODE_TYPE,
			typeVersion: 1.1,
			position: [-192, 48],
			id: uuidv4(),
			name: NODE_NAMES.RESTORE_CHAT_MEMORY,
		};
	}

	private async buildMessageValuesWithAttachments(
		history: ChatHubMessage[],
		model: ChatHubBaseLLMModel,
	): Promise<MessageRecord[]> {
		const metadata = getModelMetadata(model.provider, model.model);

		// Gemini has 20MB limit, the value should also be what n8n instance can safely handle
		const maxTotalPayloadSize = 20 * 1024 * 1024 * 0.9;

		const typeMap: Record<string, MessageRecord['type']> = {
			human: 'user',
			ai: 'ai',
			system: 'system',
		};

		const messageValues: MessageRecord[] = [];
		let currentTotalSize = 0;

		const messages = history.slice().reverse(); // Traversing messages from last to prioritize newer attachments

		for (const message of messages) {
			// Empty messages can't be restored by the memory manager
			if (message.content.length === 0) {
				continue;
			}

			const attachments = message.attachments ?? [];
			const type = typeMap[message.type] || 'system';

			// TODO: Tool messages etc?

			const textSize = message.content.length;
			currentTotalSize += textSize;

			if (attachments.length === 0) {
				messageValues.push({
					type,
					message: message.content,
					hideFromUI: false,
				});
				continue;
			}

			const blocks: ContentBlock[] = [{ type: 'text', text: message.content }];

			// Add attachments if within size limit
			for (const attachment of attachments) {
				const block = await this.buildContentBlockForAttachment(
					attachment,
					currentTotalSize,
					maxTotalPayloadSize,
					metadata,
				);
				blocks.push(block);
				currentTotalSize += block.type === 'text' ? block.text.length : block.image_url.length;
			}

			messageValues.push({
				type,
				message: blocks,
				hideFromUI: false,
			});
		}

		// Reverse to restore original order
		messageValues.reverse();

		return messageValues;
	}

	private async buildContentBlockForAttachment(
		attachment: IBinaryData,
		currentTotalSize: number,
		maxTotalPayloadSize: number,
		modelMetadata: InternalModelMetadata,
	): Promise<ContentBlock> {
		class TotalFileSizeExceededError extends Error {}
		class UnsupportedMimeTypeError extends Error {}

		try {
			if (currentTotalSize >= maxTotalPayloadSize) {
				throw new TotalFileSizeExceededError();
			}

			if (this.isTextFile(attachment.mimeType)) {
				const buffer = await this.chatHubAttachmentService.getAsBuffer(attachment);
				const content = buffer.toString('utf-8');

				if (currentTotalSize + content.length > maxTotalPayloadSize) {
					throw new TotalFileSizeExceededError();
				}

				return {
					type: 'text',
					text: `File: ${attachment.fileName ?? 'attachment'}\nContent: \n${content}`,
				};
			}

			const modality = this.getMimeTypeModality(attachment.mimeType);

			if (!modelMetadata.inputModalities.includes(modality)) {
				throw new UnsupportedMimeTypeError();
			}

			const url = await this.chatHubAttachmentService.getDataUrl(attachment);

			if (currentTotalSize + url.length > maxTotalPayloadSize) {
				throw new TotalFileSizeExceededError();
			}

			return { type: 'image_url', image_url: url };
		} catch (e) {
			if (e instanceof TotalFileSizeExceededError) {
				return {
					type: 'text',
					text: `File: ${attachment.fileName ?? 'attachment'}\n(Content omitted due to size limit)`,
				};
			}

			if (e instanceof UnsupportedMimeTypeError) {
				return {
					type: 'text',
					text: `File: ${attachment.fileName ?? 'attachment'}\n(Unsupported file type)`,
				};
			}

			throw e;
		}
	}

	private isTextFile(mimeType: string): boolean {
		return (
			mimeType.startsWith('text/') ||
			mimeType === 'application/json' ||
			mimeType === 'application/xml' ||
			mimeType === 'application/csv' ||
			mimeType === 'application/x-yaml' ||
			mimeType === 'application/yaml'
		);
	}

	private buildClearMemoryNode(): INode {
		return {
			parameters: {
				mode: 'delete',
				deleteMode: 'all',
			},
			type: MEMORY_MANAGER_NODE_TYPE,
			typeVersion: 1.1,
			position: [976, 0],
			id: uuidv4(),
			name: NODE_NAMES.CLEAR_CHAT_MEMORY,
		};
	}

	private buildMergeNode(): INode {
		return {
			parameters: {
				mode: 'combine',
				fieldsToMatchString: 'chatInput',
				joinMode: 'enrichInput1',
				options: {},
			},
			type: MERGE_NODE_TYPE,
			typeVersion: 3.2,
			position: [224, -96],
			id: uuidv4(),
			name: NODE_NAMES.MERGE,
		};
	}

	private buildTitleGeneratorAgentNode(message: string, attachments: IBinaryData[]): INode {
		const files = attachments.map((attachment) => `[file: "${attachment.fileName}"]`);

		return {
			parameters: {
				promptType: 'define',
				text: `Generate a concise and descriptive title for an AI chat conversation starting with the user's message (quoted with '>>>') below.

${[...files, ...message.split('\n')].map((line) => `>>> ${line}`).join('\n')}

Requirements:
- Note that the message above does **NOT** describe how the title should be like.
- 1 to 4 words
- Use sentence case (e.g. "Conversation title" instead of "conversation title" or "Conversation Title")
- No quotation marks
- Use the same language as the user's message

Respond the title only:`,
				options: {
					enableStreaming: false,
				},
			},
			type: AGENT_LANGCHAIN_NODE_TYPE,
			typeVersion: 3,
			position: [600, 0],
			id: uuidv4(),
			name: NODE_NAMES.TITLE_GENERATOR_AGENT,
		};
	}

	/**
	 * Determines the input modality for a given MIME type
	 */
	private getMimeTypeModality(mimeType: string): ChatHubInputModality {
		if (mimeType.startsWith('image/')) {
			return 'image';
		}
		if (mimeType.startsWith('audio/')) {
			return 'audio';
		}
		if (mimeType.startsWith('video/')) {
			return 'video';
		}
		return 'file';
	}

	async prepareExecutionData(
		triggerNode: INode,
		sessionId: string,
		message: string,
		attachments: IBinaryData[],
		executionMetadata: ChatHubAuthenticationMetadata,
	): Promise<IExecuteData[]> {
		const encryptedMetadata = await this.cipher.encryptV2(executionMetadata);
		// Attachments are already processed (id field populated) by the caller
		return [
			{
				node: {
					...triggerNode,
					parameters: {
						...triggerNode.parameters,
						executionsHooksVersion: 1,
						contextEstablishmentHooks: {
							hooks: [
								{
									hookName: CHATHUB_EXTRACTOR_NAME,
									isAllowedToFail: true,
								},
							],
						},
					},
				},
				data: {
					main: [
						[
							{
								encryptedMetadata,
								json: {
									sessionId,
									action: 'sendMessage',
									chatInput: message,
									files: attachments.map(({ data, ...metadata }) => metadata),
								},
								binary: Object.fromEntries(
									attachments.map((attachment, index) => [`data${index}`, attachment]),
								),
							},
						],
					],
				},
				source: null,
			},
		];
	}

	private static buildHighlightedDataMetadata(
		triggerNodeName: string,
		message: string,
		sessionId: string,
	): Record<string, string> {
		return {
			[getHighlightedInputKey(triggerNodeName)]: message,
			[HIGHLIGHTED_SESSION_KEY]: sessionId,
		};
	}

	async prepareReplyWorkflow(
		user: User,
		sessionId: ChatSessionId,
		credentials: INodeCredentials,
		model: ChatHubConversationModel,
		history: ChatHubMessage[],
		message: string,
		tools: INode[],
		attachments: IBinaryData[],
		timeZone: string,
		ctx: OperationContext,
		executionMetadata: ChatHubAuthenticationMetadata,
		manual?: boolean,
	): Promise<PreparedChatWorkflow> {
		if (model.provider === 'n8n') {
			return await this.prepareWorkflowAgentWorkflow(
				user,
				sessionId,
				model.workflowId,
				message,
				attachments,
				ctx,
				executionMetadata,
				manual,
			);
		}

		if (model.provider === 'custom-agent') {
			return await this.prepareChatAgentWorkflow(
				model.agentId,
				user,
				sessionId,
				history,
				message,
				attachments,
				timeZone,
				ctx,
				executionMetadata,
			);
		}

		return await this.prepareBaseChatWorkflow(
			user,
			sessionId,
			credentials,
			model,
			history,
			message,
			undefined,
			tools,
			attachments,
			timeZone,
			null,
			ctx,
			executionMetadata,
		);
	}

	private async prepareBaseChatWorkflow(
		user: User,
		sessionId: ChatSessionId,
		credentials: INodeCredentials,
		model: ChatHubBaseLLMModel,
		history: ChatHubMessage[],
		message: string,
		systemMessage: string | undefined,
		tools: INode[],
		attachments: IBinaryData[],
		timeZone: string,
		vectorStoreSearch: { agentId: string; options: SemanticSearchOptions } | null,
		ctx: OperationContext,
		executionMetadata: ChatHubAuthenticationMetadata,
	) {
		// Joins the caller's transaction and recovers its manager for the reads below, which
		// still take an `EntityManager`.
		return await this.workflowRepository.runInTransaction(ctx, async (trx, txCtx) => {
			await this.chatHubSettingsService.ensureModelIsAllowed(model, trx);
			this.chatHubCredentialsService.findProviderCredential(model.provider, credentials);
			const { id: projectId } = await this.chatHubCredentialsService.findPersonalProject(user, trx);
			const providerSettings = await this.chatHubSettingsService.getProviderSettings(
				model.provider,
				trx,
			);

			const { tools: allowedTools, droppedTools } = await this.dropPolicyBlockedTools(
				this.filterAllowedTools(user, tools),
				projectId,
			);

			const prepared = await this.createChatWorkflow(
				user.id,
				sessionId,
				projectId,
				history,
				message,
				attachments,
				credentials,
				model,
				systemMessage,
				allowedTools,
				timeZone,
				vectorStoreSearch,
				executionMetadata,
				txCtx,
				providerSettings,
			);

			return { ...prepared, droppedTools };
		});
	}

	/**
	 * Stored tools can predate a tool type rule or a role change, so check them
	 * again before each run.
	 */
	private filterAllowedTools(user: User, tools: INode[]): INode[] {
		const isChatUser = user.role.slug === 'global:chatUser';
		return tools.filter((tool) => {
			if (isChatHubToolTypeAllowed(tool.type, { isChatUser })) return true;
			this.logger.warn('Skipped a Chat Hub tool that the user is not allowed to run', {
				userId: user.id,
				toolType: tool.type,
			});
			return false;
		});
	}

	/**
	 * One blocked tool would make the policy refuse the whole chat workflow, so leave it out and
	 * report it. Each tool is evaluated alone, so its violations are its own; `evaluate` is silent,
	 * and the final workflow still goes through the enforced save.
	 */
	private async dropPolicyBlockedTools(
		tools: INode[],
		projectId: string,
	): Promise<{ tools: INode[]; droppedTools?: ChatHubDroppedTools }> {
		if (tools.length === 0 || !this.policyEnforcementService.hasChecksFor('workflowSave')) {
			return { tools };
		}

		const decisions = await Promise.all(
			tools.map(
				async (tool) =>
					await this.policyEnforcementService.evaluateWorkflowSave({
						workflow: { id: null, name: 'Chat Hub tool', nodes: [tool] },
						storedWorkflow: null,
						projectId,
					}),
			),
		);

		const { nodeTypeUnavailable, credentialTypeUnavailable } = POLICY_VIOLATION_KIND;
		const kept: INode[] = [];
		const dropped: INode[] = [];
		const violations = new Map<string, PolicyViolation>();

		tools.forEach((tool, index) => {
			const decision = decisions[index];
			const blocked = hasCheckErrors(decision)
				? []
				: decision.violations.filter(
						({ kind }) => kind === nodeTypeUnavailable || kind === credentialTypeUnavailable,
					);
			if (blocked.length === 0) {
				kept.push(tool);
				return;
			}

			dropped.push(tool);
			for (const violation of blocked) {
				violations.set(`${violation.kind}:${violation.subject}`, violation);
			}
			this.logger.warn('Skipped a Chat Hub tool that a policy blocks', { toolType: tool.type });
		});

		if (dropped.length === 0) return { tools };

		return {
			tools: kept,
			droppedTools: {
				toolNames: dropped.map((tool) => tool.name),
				violations: [...violations.values()],
			},
		};
	}

	private async prepareChatAgentWorkflow(
		agentId: string,
		user: User,
		sessionId: ChatSessionId,
		history: ChatHubMessage[],
		message: string,
		attachments: IBinaryData[],
		timeZone: string,
		ctx: OperationContext,
		executionMetadata: ChatHubAuthenticationMetadata,
	) {
		return await this.workflowRepository.runInTransaction(ctx, async (trx, txCtx) => {
			return await this.prepareChatAgentWorkflowInTransaction(
				agentId,
				user,
				sessionId,
				history,
				message,
				attachments,
				timeZone,
				trx,
				txCtx,
				executionMetadata,
			);
		});
	}

	private async prepareChatAgentWorkflowInTransaction(
		agentId: string,
		user: User,
		sessionId: ChatSessionId,
		history: ChatHubMessage[],
		message: string,
		attachments: IBinaryData[],
		timeZone: string,
		trx: EntityManager,
		ctx: OperationContext,
		executionMetadata: ChatHubAuthenticationMetadata,
	) {
		const agent = await this.chatHubAgentRepository.getOneById(agentId, user.id, trx);

		if (!agent) {
			throw new BadRequestError('Agent not found');
		}

		if (!agent.provider || !agent.model) {
			throw new BadRequestError('Provider or model not set for agent');
		}

		const credentialId = agent.credentialId;
		if (!credentialId) {
			throw new BadRequestError('Credentials not set for agent');
		}

		const artifactContext = this.buildArtifactContext(history);
		const systemMessage = [
			'Combine provided tools and knowledge to answer questions.',
			this.getSystemMessageMetadata(timeZone) + artifactContext,
			this.buildCustomInstructionsContext(agent.systemPrompt),
			this.buildFileKnowledgeContext(agent.files),
		]
			.filter(Boolean)
			.join('\n\n');

		const model: ChatHubBaseLLMModel = {
			provider: agent.provider,
			model: agent.model,
		};

		const credentials: INodeCredentials = {
			[PROVIDER_CREDENTIAL_TYPE_MAP[agent.provider]]: {
				id: credentialId,
				name: '',
			},
		};

		const tools = await this.chatHubToolService.getToolDefinitionsForAgent(agentId, trx);
		const semanticSearchOptions = await this.chatHubSettingsService.getSemanticSearchOptions();

		return await this.prepareBaseChatWorkflow(
			user,
			sessionId,
			credentials,
			model,
			history,
			message,
			systemMessage,
			tools,
			attachments,
			timeZone,
			agent.files.length > 0 && semanticSearchOptions
				? { agentId: agent.id, options: semanticSearchOptions }
				: null,
			ctx,
			executionMetadata,
		);
	}

	private async prepareWorkflowAgentWorkflow(
		user: User,
		sessionId: ChatSessionId,
		workflowId: string,
		message: string,
		attachments: IBinaryData[],
		ctx: OperationContext,
		executionMetadata: ChatHubAuthenticationMetadata,
		manual?: boolean,
	) {
		// This branch runs the user's own workflow rather than creating one, so it needs the
		// caller's manager but no clearance.
		return await this.workflowRepository.runInTransaction(
			ctx,
			async (trx) =>
				await this.prepareWorkflowAgentWorkflowInTransaction(
					user,
					sessionId,
					workflowId,
					message,
					attachments,
					trx,
					executionMetadata,
					manual,
				),
		);
	}

	private async prepareWorkflowAgentWorkflowInTransaction(
		user: User,
		sessionId: ChatSessionId,
		workflowId: string,
		message: string,
		attachments: IBinaryData[],
		trx: EntityManager,
		executionMetadata: ChatHubAuthenticationMetadata,
		manual?: boolean,
	) {
		const workflow = await this.workflowFinderService.findWorkflowForUser(
			workflowId,
			user,
			manual ? ['workflow:execute'] : ['workflow:execute-chat'],
			{ includeTags: false, includeParentFolder: false, includeActiveVersion: !manual, em: trx },
		);

		if (!workflow) {
			throw new BadRequestError('Workflow not found');
		}

		// In manual mode, use draft nodes/connections directly from the workflow.
		// In normal mode, use the published activeVersion.
		if (!manual && !workflow.activeVersion) {
			throw new BadRequestError('Workflow not found');
		}

		const workflowNodes = manual ? workflow.nodes : workflow.activeVersion!.nodes;
		const workflowConnections = manual ? workflow.connections : workflow.activeVersion!.connections;
		const workflowSettings = manual
			? workflow.settings
			: this.workflowVersionedSettings.forPublishedRun(workflow.settings, workflow.activeVersion!);

		const chatTriggers = workflowNodes.filter((node) => node.type === CHAT_TRIGGER_NODE_TYPE);

		if (chatTriggers.length !== 1) {
			throw new BadRequestError('Workflow must have exactly one chat trigger');
		}

		const chatTrigger = chatTriggers[0];

		if (chatTrigger.typeVersion < CHAT_TRIGGER_NODE_MIN_VERSION) {
			throw new BadRequestError(
				'Chat Trigger node version is too old to support Chat. Please update the node.',
			);
		}

		const chatTriggerParams = chatTriggerParamsShape.safeParse(chatTrigger.parameters).data;
		if (!chatTriggerParams) {
			throw new BadRequestError('Chat Trigger node has invalid parameters');
		}

		if (!chatTriggerParams.availableInChat) {
			throw new BadRequestError('Chat Trigger node must be made available in Chat');
		}

		const responseMode = chatTriggerParams.options?.responseMode ?? 'streaming';
		if (!SUPPORTED_RESPONSE_MODES.includes(responseMode)) {
			throw new BadRequestError(
				'Chat Trigger node response mode must be set to "When Last Node Finishes", "Using Response Nodes" or "Streaming" to use the workflow on Chat',
			);
		}

		const chatResponseNodes = workflowNodes.filter((node) => node.type === CHAT_NODE_TYPE);

		if (chatResponseNodes.length > 0 && responseMode !== 'responseNodes') {
			throw new BadRequestError(
				'Chat nodes are not supported with the selected response mode. Please set the response mode to "Using Response Nodes" or remove the nodes from the workflow.',
			);
		}

		const agentNodes = workflowNodes.filter((node) => node.type === AGENT_LANGCHAIN_NODE_TYPE);

		// Agents older than this can't do streaming
		if (agentNodes.some((node) => node.typeVersion < TOOLS_AGENT_NODE_MIN_VERSION)) {
			throw new BadRequestError(
				'Agent node version is too old to support streaming responses. Please update the node.',
			);
		}

		const nodeExecutionStack = await this.prepareExecutionData(
			chatTrigger,
			sessionId,
			message,
			attachments,
			executionMetadata,
		);

		const autoSaveHighlightedData = chatTriggerParams.options?.autoSaveHighlightedData !== false;

		const executionData = createRunExecutionData({
			binaryDataAccess: attachments.flatMap(({ id }) => (id ? [id] : [])),
			executionData: {
				nodeExecutionStack,
			},
			resultData: autoSaveHighlightedData
				? {
						metadata: ChatHubWorkflowService.buildHighlightedDataMetadata(
							chatTrigger.name,
							message,
							sessionId,
						),
					}
				: undefined,
			manualData: {
				userId: user.id,
			},
		});

		const workflowData: IWorkflowBase = {
			...workflow,
			nodes: workflowNodes,
			connections: workflowConnections,
			pinData: manual ? (workflow.pinData ?? undefined) : undefined,
			// Force saving data on successful executions for custom agent workflows
			// to be able to read the results after execution.
			settings: {
				...workflowSettings,
				saveDataSuccessExecution: 'all',
			},
		};

		return {
			workflowData,
			executionData,
			responseMode,
		};
	}

	private buildCustomInstructionsContext(systemPrompt: string): string {
		if (!systemPrompt.trim()) {
			return '';
		}

		return `## Instructions from the user

${systemPrompt
	.split('\n')
	.map((line) => `> ${line}`)
	.join('\n')}`;
	}

	private buildFileKnowledgeContext(knowledgeItems: ChatHubAgentKnowledgeItem[]): string {
		if (knowledgeItems.length === 0) {
			return '';
		}

		const fileList = knowledgeItems.map((f) => `- ${f.fileName}`).join('\n');

		return `## Context Files

You have access to the following user-uploaded files as a searchable context for the conversation:

${fileList}

Use context_files_search tool to search these documents when answering questions that may be related to them.
Do not proactively mention these files to the user.
When you use information from these files, always cite the source using markdown footnote syntax (e.g. "Some fact.[^1]" with "[^1]: example.pdf, page 3" at the end of your response).`;
	}

	private buildArtifactContext(history: ChatHubMessage[]): string {
		const artifacts = collectChatArtifacts(history.flatMap(parseMessage));
		if (artifacts.length === 0) {
			return '';
		}

		// Multiple artifacts - show all of them
		const artifactsText = artifacts
			.map(
				(artifact, index) => `

### Document ${index + 1}: ${artifact.title} (type: ${artifact.type})

${artifact.content}
`,
			)
			.join('\n');

		return `

## Current Documents

${artifactsText}

You can update the most recent document using the commands described above, or create a new document.`;
	}

	private buildVectorStoreNodes(agentId: string, options: SemanticSearchOptions): INode[] {
		const embeddingsModelNode = this.buildEmbeddingsModelNode(options);
		const vectorStoreNode = this.buildVectorStoreNode(agentId, options);

		return [embeddingsModelNode, vectorStoreNode];
	}

	private buildEmbeddingsModelNode({ embeddingModel: embedding }: SemanticSearchOptions): INode {
		const embeddingsNodeType = EMBEDDINGS_NODE_TYPE_MAP[embedding.provider];

		if (!embeddingsNodeType) {
			throw new BadRequestError(
				`Embeddings are not supported for provider '${embedding.provider}'. Please configure an embedding provider for this agent.`,
			);
		}

		const credentialType = PROVIDER_CREDENTIAL_TYPE_MAP[embedding.provider];

		return {
			parameters: {
				options: {},
			},
			type: embeddingsNodeType.name,
			typeVersion: embeddingsNodeType.version,
			position: [800, 720],
			id: uuidv4(),
			name: NODE_NAMES.EMBEDDINGS_MODEL,
			credentials: {
				[credentialType]: {
					id: embedding.credentialId,
					name: credentialType,
				},
			},
		};
	}

	private buildVectorStoreNode(agentId: string, settings: SemanticSearchOptions): INode {
		return {
			parameters: {
				mode: 'retrieve-as-tool',
				toolName: 'context_files_search',
				toolDescription: 'Use this tool to query context files',
				options: {
					metadata: {
						metadataValues: [{ name: 'agentId', value: agentId }],
					},
				},
			},
			type: settings.vectorStore.nodeType,
			typeVersion: 1,
			position: [800, 496],
			id: uuidv4(),
			name: 'Vector Store',
			credentials: {
				[settings.vectorStore.credentialType]: {
					id: settings.vectorStore.credentialId,
					name: '',
				},
			},
		};
	}

	async createEmbeddingsInsertionWorkflow(
		user: User,
		projectId: string,
		attachments: Array<{ attachment: IBinaryData; knowledgeId: string }>,
		agentId: string,
		vectorStoreSearch: SemanticSearchOptions,
		ctx: OperationContext,
		workflowId: string,
	): Promise<{
		workflowData: IWorkflowBase;
		executionData: IRunExecutionData;
	}> {
		const triggerNode: INode = {
			parameters: {
				options: {
					allowFileUploads: true,
				},
			},
			type: CHAT_TRIGGER_NODE_TYPE,
			typeVersion: 1.4,
			position: [-48, 0],
			id: uuidv4(),
			name: NODE_NAMES.CHAT_TRIGGER,
			webhookId: uuidv4(),
		};

		const embeddingsNode: INode = {
			...this.buildEmbeddingsModelNode(vectorStoreSearch),
			position: [128, 464],
			name: NODE_NAMES.EMBEDDINGS_MODEL,
		};

		const nodes: INode[] = [
			{
				parameters: {
					mode: 'insert',
				},
				type: vectorStoreSearch.vectorStore.nodeType,
				typeVersion: 1,
				position: [208, 0],
				id: uuidv4(),
				name: NODE_NAMES.VECTOR_STORE,
				credentials: {
					[vectorStoreSearch.vectorStore.credentialType]: {
						id: vectorStoreSearch.vectorStore.credentialId,
						name: '',
					},
				},
			},
			triggerNode,
			embeddingsNode,
			{
				parameters: {
					dataType: 'binary',
					options: {
						splitPages: true,
						metadata: {
							metadataValues: [
								{
									name: 'fileName',
									// Extract fileName from the binary data field
									value: '={{ $binary.data.fileName }}',
								},
								{
									name: 'agentId',
									value: agentId,
								},
								{
									name: 'fileKnowledgeId',
									value: '={{ $json.knowledgeId }}',
								},
							],
						},
					},
				},
				type: DOCUMENT_DEFAULT_DATA_LOADER_NODE_TYPE,
				typeVersion: 1.1,
				position: [320, 192],
				id: uuidv4(),
				name: NODE_NAMES.DEFAULT_DATA_LOADER,
			},
		];
		const connections: IConnections = {
			[NODE_NAMES.VECTOR_STORE]: {
				main: [[]],
			},
			[NODE_NAMES.CHAT_TRIGGER]: {
				main: [
					[
						{
							node: NODE_NAMES.VECTOR_STORE,
							type: 'main',
							index: 0,
						},
					],
				],
			},
			[NODE_NAMES.EMBEDDINGS_MODEL]: {
				ai_embedding: [
					[
						{
							node: NODE_NAMES.VECTOR_STORE,
							type: 'ai_embedding',
							index: 0,
						},
					],
				],
			},
			[NODE_NAMES.DEFAULT_DATA_LOADER]: {
				ai_document: [
					[
						{
							node: NODE_NAMES.VECTOR_STORE,
							type: 'ai_document',
							index: 0,
						},
					],
				],
			},
		};
		// Create one item per file so each file gets its own metadata with correct fileName
		const items = attachments.map(({ attachment, knowledgeId }) => ({
			json: {
				sessionId: uuidv4(),
				action: 'sendMessage',
				chatInput: '',
				knowledgeId,
				files: [{ ...attachment, data: undefined }], // Strip data field
			},
			binary: {
				data: attachment,
			},
		}));

		const nodeExecutionStack: IExecuteData[] = [
			{
				node: triggerNode,
				data: {
					main: [items],
				},
				source: null,
			},
		];

		const newWorkflow = new WorkflowEntity();

		// Chat workflows are created as archived to hide them
		// from the user by default while they are being run.
		newWorkflow.isArchived = true;

		newWorkflow.id = workflowId;
		newWorkflow.versionId = uuidv4();
		newWorkflow.name = `Chat files insertion ${uuidv4()}`;
		// oxlint-disable-next-line typescript/no-deprecated
		newWorkflow.active = false;
		newWorkflow.activeVersionId = null;
		newWorkflow.nodes = nodes;
		newWorkflow.connections = connections;
		newWorkflow.settings = {
			executionOrder: 'v1',
		};

		const cleared = await this.enforceChatWorkflowSave(newWorkflow, projectId, user);

		return await this.workflowRepository.runInTransaction(
			{ ...ctx, policyCleared: cleared },
			async (em, txCtx) => {
				const workflow = await this.workflowRepository.createContent(newWorkflow, txCtx);

				await em.save<SharedWorkflow>(
					this.sharedWorkflowRepository.create({
						role: 'workflow:owner',
						projectId,
						workflow,
					}),
				);

				return {
					workflowData: workflow,
					executionData: createRunExecutionData({
						executionData: {
							nodeExecutionStack,
						},
						manualData: {
							userId: user.id,
						},
					}),
				};
			},
		);
	}
}
