import type { AiGatewayConfigDto } from '@n8n/api-types';
import type { TelemetryProxy } from '@n8n/backend-services';
import { User } from '@n8n/db';
import { WorkflowTechnique } from '@n8n/workflow-sdk/prompts/best-practices';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { NodeCatalogService } from '@/node-catalog';
import type { AiGatewayService } from '@/services/ai-gateway.service';

import { createGetWorkflowBestPracticesTool } from '../tools/workflow-builder/get-workflow-best-practices.tool';
import { createGetWorkflowNodeTypesTool } from '../tools/workflow-builder/get-workflow-node-types.tool';
import { createGetWorkflowSdkReferenceTool } from '../tools/workflow-builder/get-workflow-sdk-reference.tool';
import { createSearchWorkflowNodesTool } from '../tools/workflow-builder/search-workflow-nodes.tool';

vi.mock('@n8n/ai-workflow-builder', () => ({
	SDK_IMPORT_STATEMENT: "import { workflow } from '@n8n/workflow-sdk';",
	MCP_GET_SDK_REFERENCE_TOOL: {
		toolName: 'get_workflow_sdk_reference',
		displayTitle: 'Get SDK Reference',
	},
	MCP_GET_WORKFLOW_BEST_PRACTICES_TOOL: {
		toolName: 'get_workflow_best_practices',
		displayTitle: 'Getting workflow best practices',
	},
	CODE_BUILDER_SEARCH_NODES_TOOL: {
		toolName: 'search_nodes',
		displayTitle: 'Search nodes',
	},
	CODE_BUILDER_GET_NODE_TYPES_TOOL: {
		toolName: 'get_node_types',
		displayTitle: 'Get node types',
	},
}));

const textOf = (result: { content: Array<{ type: string; text?: string }> }) =>
	result.content.map((c) => c.text ?? '').join('\n');

const structuredOf = (result: { structuredContent?: unknown }) =>
	result.structuredContent as Record<string, unknown> | undefined;

function collectStrings(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap(collectStrings);
	if (typeof value === 'object' && value !== null) {
		return Object.values(value).flatMap(collectStrings);
	}
	return [];
}

/**
 * Checks that `structuredContent` contains every non-empty line from `content`.
 * Clients that read only `structuredContent` then receive the same guidance and metadata.
 */
function assertContentCoveredByStructuredContent(
	result: { content: Array<{ type: string; text?: string }>; structuredContent?: unknown },
	isCoveredByFormattedField?: (line: string) => boolean,
) {
	const structuredLines = new Set(
		collectStrings(result.structuredContent).flatMap((value) =>
			value
				.split('\n')
				.map((line) => line.trim())
				.filter(Boolean),
		),
	);
	const lines = textOf(result)
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);

	expect(lines.length).toBeGreaterThan(0);

	const uncovered = lines.filter(
		(line) => !structuredLines.has(line) && !isCoveredByFormattedField?.(line),
	);

	expect(uncovered).toEqual([]);
}

describe('documentation MCP tools content and structuredContent parity', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let telemetry: Mocked<TelemetryProxy>;
	let nodeCatalogService: Mocked<NodeCatalogService>;
	let aiGatewayService: Mocked<AiGatewayService>;

	const expectedGatewayCredits = {
		credentialTypes: ['openAiApi'],
		nodes: ['@n8n/n8n-nodes-langchain.openAi'],
	};
	const expectedGatewayLine = `gatewayCredits: ${JSON.stringify(expectedGatewayCredits)}`;
	const gatewayConfig: AiGatewayConfigDto = {
		nodes: expectedGatewayCredits.nodes,
		credentialTypes: expectedGatewayCredits.credentialTypes,
		providerConfig: {},
	} as AiGatewayConfigDto;

	beforeEach(() => {
		vi.clearAllMocks();
		telemetry = mock<TelemetryProxy>();
		nodeCatalogService = mock<NodeCatalogService>();
		aiGatewayService = mock<AiGatewayService>();
		aiGatewayService.isAvailable.mockResolvedValue({ available: false });
		nodeCatalogService.searchNodes.mockResolvedValue({
			results: 'Matching nodes:\n- n8n-nodes-base.gmail\n- @n8n/n8n-nodes-langchain.openAi',
			queriesWithNoResults: [],
		});
		nodeCatalogService.getNodeTypes.mockResolvedValue(
			'interface GmailParams {\n  resource: "message";\n}',
		);
	});

	describe('get_workflow_best_practices', () => {
		test('preserves all text lines including grouping guidance in structuredContent for technique="list"', async () => {
			const tool = createGetWorkflowBestPracticesTool(user, telemetry);
			const result = await tool.handler({ technique: 'list' }, {} as never);
			const structured = structuredOf(result);
			const available = structured?.availableTechniques as Array<{
				technique: string;
				description: string;
				hasDocumentation: boolean;
			}>;
			expect(Array.isArray(available)).toBe(true);
			expect(available.length).toBeGreaterThan(0);
			const expectedTechniqueLines = new Set(
				available.map(
					(t) =>
						`- ${t.technique}${t.hasDocumentation ? '' : ' (no detailed documentation yet)'} — ${t.description}`,
				),
			);

			assertContentCoveredByStructuredContent(result, (line) => expectedTechniqueLines.has(line));
		});

		test.each([WorkflowTechnique.CHATBOT, WorkflowTechnique.MONITORING])(
			'preserves all text lines in structuredContent for technique="%s"',
			async (technique) => {
				const tool = createGetWorkflowBestPracticesTool(user, telemetry);
				const result = await tool.handler({ technique }, {} as never);

				assertContentCoveredByStructuredContent(result);
			},
		);
	});

	describe('get_workflow_sdk_reference', () => {
		test.each([undefined, 'import', 'groups'])(
			'preserves all text lines in structuredContent for section=%s',
			async (section) => {
				const tool = createGetWorkflowSdkReferenceTool(user, telemetry);
				const result = await tool.handler({ section }, {} as never);

				expect(structuredOf(result)?.reference).toBe(textOf(result));
				assertContentCoveredByStructuredContent(result);
			},
		);
	});

	describe('search_nodes', () => {
		test('preserves search results in structuredContent when Gateway credits are unavailable', async () => {
			const tool = createSearchWorkflowNodesTool(
				user,
				nodeCatalogService,
				telemetry,
				aiGatewayService,
			);
			const result = await tool.handler({ queries: ['gmail'] }, {} as never);

			expect(structuredOf(result)?.gatewayCredits).toBeUndefined();
			assertContentCoveredByStructuredContent(result);
		});

		test('preserves search results and gatewayCredits in structuredContent when Gateway credits are available', async () => {
			aiGatewayService.isAvailable.mockResolvedValue({ available: true, config: gatewayConfig });
			const tool = createSearchWorkflowNodesTool(
				user,
				nodeCatalogService,
				telemetry,
				aiGatewayService,
			);
			const result = await tool.handler({ queries: ['openai'] }, {} as never);

			expect(structuredOf(result)?.gatewayCredits).toEqual(expectedGatewayCredits);
			assertContentCoveredByStructuredContent(result, (line) => line === expectedGatewayLine);
		});
	});

	describe('get_node_types', () => {
		test('preserves definitions in structuredContent when Gateway credits are unavailable', async () => {
			const tool = createGetWorkflowNodeTypesTool(
				user,
				nodeCatalogService,
				telemetry,
				aiGatewayService,
			);
			const result = await tool.handler(
				{ nodeIds: [{ nodeId: 'n8n-nodes-base.gmail' }] },
				{} as never,
			);

			expect(structuredOf(result)?.gatewayCredits).toBeUndefined();
			assertContentCoveredByStructuredContent(result);
		});

		test('preserves definitions and gatewayCredits in structuredContent when Gateway credits are available', async () => {
			aiGatewayService.isAvailable.mockResolvedValue({ available: true, config: gatewayConfig });
			const tool = createGetWorkflowNodeTypesTool(
				user,
				nodeCatalogService,
				telemetry,
				aiGatewayService,
			);
			const result = await tool.handler(
				{ nodeIds: [{ nodeId: '@n8n/n8n-nodes-langchain.openAi' }] },
				{} as never,
			);

			expect(structuredOf(result)?.gatewayCredits).toEqual(expectedGatewayCredits);
			assertContentCoveredByStructuredContent(result, (line) => line === expectedGatewayLine);
		});
	});
});
