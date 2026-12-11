/**
 * Subnode factory functions for creating type-safe AI/LangChain subnodes.
 *
 * These functions create subnode instances with proper category markers,
 * ensuring type safety when used in SubnodeConfig.
 *
 * @example
 * ```typescript
 * import { languageModel, tool, node } from '@n8n/workflow-sdk';
 *
 * const model = languageModel({
 *   type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
 *   version: 1.2,
 *   config: { parameters: { model: 'gpt-4' } }
 * });
 *
 * const codeRunner = tool({
 *   type: '@n8n/n8n-nodes-langchain.toolCode',
 *   version: 1.1,
 *   config: { parameters: { code: 'return "hello"' } }
 * });
 *
 * const agent = node({
 *   type: '@n8n/n8n-nodes-langchain.agent',
 *   version: 1.7,
 *   config: {
 *     subnodes: { model, tools: [codeRunner] }
 *   }
 * });
 * ```
 */

import { v4 as uuid } from 'uuid';

import { normalizeNodeConfig } from './node-builder';
import { resolveNodeInput, type NodeFactoryArgs } from './node-input';
import { createFromAIExpression } from '../../expression';
import type {
	NodeConfig,
	NodeInput,
	NodeInstance,
	LanguageModelInstance,
	MemoryInstance,
	ToolInstance,
	OutputParserInstance,
	EmbeddingInstance,
	VectorStoreInstance,
	RetrieverInstance,
	DocumentLoaderInstance,
	TextSplitterInstance,
	RerankerInstance,
	DeclaredConnection,
	NodeChain,
	FromAIArgumentType,
	InputTarget,
	OutputSelector,
} from '../../types/base';

// =============================================================================
// Internal Subnode Instance Implementation
// =============================================================================

/**
 * Generate a human-readable name from a node type
 */
function generateNodeName(type: string): string {
	const parts = type.split('.');
	const nodeName = parts[parts.length - 1];

	return nodeName
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.replace(/^./, (str) => str.toUpperCase())
		.replace(/^Lm/, 'LM')
		.replace(/^Llm/, 'LLM')
		.replace(/OpenAi/g, 'OpenAI')
		.replace(/Api/g, 'API');
}

/**
 * Internal subnode instance implementation with marker
 */
class SubnodeInstanceImpl<
	TType extends string,
	TVersion extends string,
	TOutput,
	TSubnodeType extends string,
> implements NodeInstance<TType, TVersion, TOutput>
{
	readonly type: TType;
	readonly version: TVersion;
	readonly config: NodeConfig;
	readonly id: string;
	readonly name: string;
	readonly _outputType?: TOutput;
	readonly _subnodeType: TSubnodeType;

	constructor(
		type: TType,
		version: TVersion,
		config: NodeConfig,
		subnodeType: TSubnodeType,
		id?: string,
		name?: string,
	) {
		this.type = type;
		this.version = version;
		this.config = normalizeNodeConfig(config);
		// An explicit `id` argument (update/clone) wins over one declared in the source,
		// so `update()` can never re-identify a node. Read the NORMALIZED config so a blank
		// declaration is treated as absent.
		this.id = id ?? this.config.id ?? uuid();
		this.name = name ?? config.name ?? generateNodeName(type);
		this._subnodeType = subnodeType;
	}

	update(config: Partial<NodeConfig>): SubnodeInstanceImpl<TType, TVersion, TOutput, TSubnodeType> {
		const mergedConfig = {
			...this.config,
			...config,
			// Identity is not patchable — see NodeInstanceImpl.update().
			id: this.config.id,
			parameters: config.parameters ?? this.config.parameters,
			credentials: config.credentials ?? this.config.credentials,
		};
		return new SubnodeInstanceImpl(
			this.type,
			this.version,
			mergedConfig,
			this._subnodeType,
			this.id,
			this.name,
		);
	}

	input(_index: number): InputTarget {
		throw new Error('Subnode input connections are managed by parent node SubnodeConfig');
	}

	output(_index: number): OutputSelector<TType, TVersion, TOutput> {
		throw new Error('Subnode output connections are managed by parent node SubnodeConfig');
	}

	then<T extends NodeInstance<string, string, unknown>>(
		_target: T | T[] | InputTarget,
		_outputIndex?: number,
	): NodeChain<NodeInstance<TType, TVersion, TOutput>, T> {
		throw new Error('Subnode connections are managed by parent node SubnodeConfig');
	}

	to<T extends NodeInstance<string, string, unknown>>(
		_target: T | T[] | InputTarget,
		_outputIndex?: number,
	): NodeChain<NodeInstance<TType, TVersion, TOutput>, T> {
		throw new Error('Subnode connections are managed by parent node SubnodeConfig');
	}

	onError<T extends NodeInstance<string, string, unknown>>(_handler: T): this {
		throw new Error('Subnode error handling is managed by parent node SubnodeConfig');
	}

	getConnections(): DeclaredConnection[] {
		return [];
	}
}

// =============================================================================
// Factory Functions
// =============================================================================

const FACTORY_NAMES: Record<string, string> = {
	ai_languageModel: 'languageModel',
	ai_memory: 'memory',
	ai_tool: 'tool',
	ai_outputParser: 'outputParser',
	ai_embedding: 'embedding',
	ai_vectorStore: 'vectorStore',
	ai_retriever: 'retriever',
	ai_document: 'documentLoader',
	ai_textSplitter: 'textSplitter',
	ai_reranker: 'reranker',
};

/**
 * Create a subnode from the arguments of a subnode factory.
 * Accepts the compact form `(type, name, parameters, options)` and the object form.
 */
function createSubnode<TNode extends NodeInput, TSubnodeType extends string>(
	args: NodeFactoryArgs<TNode>,
	subnodeType: TSubnodeType,
): SubnodeInstanceImpl<TNode['type'], `${TNode['version']}`, unknown, TSubnodeType> {
	const input = resolveNodeInput(FACTORY_NAMES[subnodeType] ?? 'subnode', args);
	return new SubnodeInstanceImpl<TNode['type'], `${TNode['version']}`, unknown, TSubnodeType>(
		input.type,
		String(input.version) as `${TNode['version']}`,
		input.config,
		subnodeType,
	);
}

/**
 * Create a language model subnode instance.
 *
 * Use this for nodes that output `ai_languageModel` connection type,
 * such as OpenAI Chat Model, Anthropic, Google Gemini, etc.
 *
 * @example
 * ```typescript
 * const model = languageModel({
 *   type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
 *   version: 1.2,
 *   config: {
 *     parameters: { model: 'gpt-4', temperature: 0.7 },
 *     credentials: { openAiApi: { name: 'OpenAI', id: 'cred-123' } }
 *   }
 * });
 * ```
 */
export function languageModel<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): LanguageModelInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_languageModel'>(args, 'ai_languageModel');
}

/**
 * Create a memory subnode instance.
 *
 * Use this for nodes that output `ai_memory` connection type,
 * such as Buffer Window Memory, Postgres Chat Memory, etc.
 *
 * @example
 * ```typescript
 * const mem = memory({
 *   type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
 *   version: 1.2,
 *   config: { parameters: { contextWindowLength: 5 } }
 * });
 * ```
 */
export function memory<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): MemoryInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_memory'>(args, 'ai_memory');
}

// =============================================================================
// Tool Factory
// =============================================================================

/**
 * Create a tool subnode instance.
 *
 * Use this for nodes that output `ai_tool` connection type,
 * such as Tool Code, Tool HTTP Request, Calculator, etc.
 *
 * Use fromAi() function to let the AI agent determine parameter values at runtime.
 *
 * @example Static config
 * ```typescript
 * const calc = tool({
 *   type: '@n8n/n8n-nodes-langchain.toolCalculator',
 *   version: 1,
 *   config: { parameters: {} }
 * });
 * ```
 *
 * @example With fromAi() for AI-driven parameters
 * ```typescript
 * import { tool, fromAi } from '@n8n/workflow-sdk';
 *
 * const gmail = tool({
 *   type: 'n8n-nodes-base.gmailTool',
 *   version: 1,
 *   config: {
 *     parameters: {
 *       sendTo: fromAi('to', 'Email address to send to'),
 *       subject: fromAi('subject', 'Email subject line'),
 *       message: fromAi('body', 'Email body content', 'string')
 *     }
 *   }
 * });
 * ```
 */
export function tool<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): ToolInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_tool'>(args, 'ai_tool');
}

/**
 * Create an output parser subnode instance.
 *
 * Use this for nodes that output `ai_outputParser` connection type,
 * such as Structured Output Parser, Auto-fixing Output Parser, etc.
 *
 * @example
 * ```typescript
 * const parser = outputParser({
 *   type: '@n8n/n8n-nodes-langchain.outputParserStructured',
 *   version: 1,
 *   config: { parameters: { schemaType: 'manual' } }
 * });
 * ```
 */
export function outputParser<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): OutputParserInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_outputParser'>(args, 'ai_outputParser');
}

/**
 * Create an embedding subnode instance.
 *
 * Use this for nodes that output `ai_embedding` connection type,
 * such as OpenAI Embeddings, Cohere Embeddings, etc.
 *
 * @example
 * ```typescript
 * const emb = embedding({
 *   type: '@n8n/n8n-nodes-langchain.embeddingsOpenAi',
 *   version: 1,
 *   config: { parameters: { model: 'text-embedding-ada-002' } }
 * });
 * ```
 */
export function embedding<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): EmbeddingInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_embedding'>(args, 'ai_embedding');
}

/**
 * Create a vector store subnode instance.
 *
 * Use this for nodes that output `ai_vectorStore` connection type,
 * such as Pinecone Vector Store, Qdrant Vector Store, etc.
 *
 * @example
 * ```typescript
 * const vs = vectorStore({
 *   type: '@n8n/n8n-nodes-langchain.vectorStorePinecone',
 *   version: 1,
 *   config: { parameters: { indexName: 'my-index' } }
 * });
 * ```
 */
export function vectorStore<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): VectorStoreInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_vectorStore'>(args, 'ai_vectorStore');
}

/**
 * Create a retriever subnode instance.
 *
 * Use this for nodes that output `ai_retriever` connection type,
 * such as Vector Store Retriever, etc.
 *
 * @example
 * ```typescript
 * const ret = retriever({
 *   type: '@n8n/n8n-nodes-langchain.retrieverVectorStore',
 *   version: 1,
 *   config: {}
 * });
 * ```
 */
export function retriever<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): RetrieverInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_retriever'>(args, 'ai_retriever');
}

/**
 * Create a document loader subnode instance.
 *
 * Use this for nodes that output `ai_document` connection type,
 * such as Default Data Loader, Binary Input Loader, etc.
 *
 * @example
 * ```typescript
 * const loader = documentLoader({
 *   type: '@n8n/n8n-nodes-langchain.documentDefaultDataLoader',
 *   version: 1,
 *   config: {}
 * });
 * ```
 */
export function documentLoader<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): DocumentLoaderInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_document'>(args, 'ai_document');
}

/**
 * Create a text splitter subnode instance.
 *
 * Use this for nodes that output `ai_textSplitter` connection type,
 * such as Character Text Splitter, Recursive Character Text Splitter, etc.
 *
 * @example
 * ```typescript
 * const splitter = textSplitter({
 *   type: '@n8n/n8n-nodes-langchain.textSplitterCharacterTextSplitter',
 *   version: 1,
 *   config: { parameters: { chunkSize: 1000 } }
 * });
 * ```
 */
export function textSplitter<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): TextSplitterInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_textSplitter'>(args, 'ai_textSplitter');
}

/**
 * Create a reranker subnode instance.
 *
 * Use this for nodes that output `ai_reranker` connection type,
 * such as Cohere Rerank, etc.
 *
 * @example
 * ```typescript
 * const rerank = reranker({
 *   type: '@n8n/n8n-nodes-langchain.rerankerCohere',
 *   version: 1,
 *   config: { parameters: { topN: 5 } }
 * });
 * ```
 */
export function reranker<TNode extends NodeInput>(
	...args: NodeFactoryArgs<TNode>
): RerankerInstance<TNode['type'], `${TNode['version']}`, unknown> {
	return createSubnode<TNode, 'ai_reranker'>(args, 'ai_reranker');
}

// =============================================================================
// Type Exports for Factory Function Signatures
// =============================================================================

export type LanguageModelFn = typeof languageModel;
export type MemoryFn = typeof memory;
export type ToolFn = typeof tool;
export type OutputParserFn = typeof outputParser;
export type EmbeddingFn = typeof embedding;
export type VectorStoreFn = typeof vectorStore;
export type RetrieverFn = typeof retriever;
export type DocumentLoaderFn = typeof documentLoader;
export type TextSplitterFn = typeof textSplitter;
export type RerankerFn = typeof reranker;

// =============================================================================
// Aliases
// =============================================================================

/**
 * Alias for embedding() - Creates an embedding subnode instance.
 *
 * This is a convenience alias for users who prefer the plural form.
 * Functionally identical to embedding().
 */
export const embeddings = embedding;
export type EmbeddingsFn = EmbeddingFn;

// =============================================================================
// fromAi Function (Top-Level SDK Function)
// =============================================================================

/**
 * Create a $fromAI expression for AI-driven parameter values.
 *
 * This is a top-level SDK function that generates $fromAI expressions
 * for tool parameters. At runtime, the AI agent will provide values
 * for these parameters based on the description.
 *
 * NEW PATTERN: Use fromAi() directly instead of config callbacks.
 *
 * @example Old pattern (deprecated):
 * ```typescript
 * tool({
 *   type: 'n8n-nodes-base.gmailTool',
 *   version: 1,
 *   config: ($) => ({ parameters: { sendTo: $.fromAI('to', 'Email recipient') } })
 * })
 * ```
 *
 * @example New pattern:
 * ```typescript
 * tool({
 *   type: 'n8n-nodes-base.gmailTool',
 *   version: 1,
 *   config: { parameters: { sendTo: fromAi('to', 'Email recipient') } }
 * })
 * ```
 *
 * @param key - Unique identifier for the parameter
 * @param description - Optional description to help the AI understand what value to provide
 * @param type - Expected value type: 'string' (default), 'number', 'boolean', 'json'
 * @param defaultValue - Optional fallback value if AI doesn't provide one
 * @returns A $fromAI expression string
 */
export function fromAi(
	key: string,
	description?: string,
	type?: FromAIArgumentType,
	defaultValue?: string | number | boolean | object,
): string {
	return createFromAIExpression(key, description, type, defaultValue);
}

export type FromAiFn = typeof fromAi;
