import type { TelemetryProxy } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import {
	bestPracticesRegistry,
	TechniqueDescription,
	WorkflowTechnique,
	type WorkflowTechniqueType,
} from '@n8n/workflow-sdk/prompts/best-practices';
import { GROUPING_GUIDANCE } from '@n8n/workflow-sdk/prompts/sdk-reference';
import z from 'zod';

import { MCP_GET_WORKFLOW_BEST_PRACTICES_TOOL } from './constants';
import {
	MODEL_SELECTION_DESCRIPTION,
	MODEL_SELECTION_GUIDE,
	MODEL_SELECTION_TECHNIQUE,
} from './model-selection-guide';
import { USER_CALLED_MCP_TOOL_EVENT } from '../../mcp.constants';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../../mcp.types';
import { trackAndRethrowToolError } from '../tool-error.utils';

const LIST_SENTINEL = 'list';

type Technique = WorkflowTechniqueType | typeof LIST_SENTINEL | typeof MODEL_SELECTION_TECHNIQUE;

const TECHNIQUE_CHOICES: readonly Technique[] = [
	LIST_SENTINEL,
	...Object.values(WorkflowTechnique),
];

const buildInputSchema = (choices: readonly Technique[]) => ({
	technique: z
		.enum(choices)
		.describe(
			`Workflow technique key to fetch best-practices guidance for. Pass "${LIST_SENTINEL}" to discover all available techniques. One of: ${choices.join(', ')}.`,
		),
});

const availableTechniqueSchema = z.object({
	technique: z.string(),
	description: z.string(),
	hasDocumentation: z.boolean(),
});

const outputSchema = {
	technique: z
		.string()
		.describe('The requested technique key, or "list" when listing all available techniques.'),
	message: z.string().describe('Human-readable summary of the response.'),
	documentation: z
		.string()
		.optional()
		.describe(
			'Best-practices documentation for the requested technique, when one with documentation was requested.',
		),
	availableTechniques: z
		.array(availableTechniqueSchema)
		.optional()
		.describe('All available techniques, returned when "list" was requested.'),
	groupingGuidance: z
		.string()
		.optional()
		.describe('Guidance on when and how to group nodes, returned when "list" was requested.'),
} satisfies z.ZodRawShape;

function buildListResponse(withModelSelection: boolean) {
	const availableTechniques = Object.entries(TechniqueDescription).map(([key, description]) => ({
		technique: key,
		description,
		hasDocumentation: bestPracticesRegistry[key as WorkflowTechniqueType] !== undefined,
	}));
	if (withModelSelection) {
		availableTechniques.push({
			technique: MODEL_SELECTION_TECHNIQUE,
			description: MODEL_SELECTION_DESCRIPTION,
			hasDocumentation: true,
		});
	}

	const documentedCount = availableTechniques.filter((t) => t.hasDocumentation).length;
	const message = `Found ${availableTechniques.length} workflow techniques. ${documentedCount} have detailed best-practices documentation. Call this tool again with a specific technique key to fetch its guidance.`;

	const text = [
		message,
		'',
		...availableTechniques.map(
			(t) =>
				`- ${t.technique}${t.hasDocumentation ? '' : ' (no detailed documentation yet)'} — ${t.description}`,
		),
		'',
		GROUPING_GUIDANCE,
	].join('\n');

	return {
		text,
		hasDocumentation: false,
		structured: {
			technique: LIST_SENTINEL,
			message,
			availableTechniques,
			groupingGuidance: GROUPING_GUIDANCE,
		},
	};
}

function buildDocumentationResponse(technique: Technique, documentation: string) {
	return {
		text: documentation,
		hasDocumentation: true,
		structured: {
			technique,
			message: `Best-practices documentation for "${technique}" retrieved.`,
			documentation,
		},
	};
}

function buildTechniqueResponse(technique: Exclude<Technique, typeof LIST_SENTINEL>) {
	if (technique === MODEL_SELECTION_TECHNIQUE) {
		return buildDocumentationResponse(technique, MODEL_SELECTION_GUIDE);
	}

	const doc = bestPracticesRegistry[technique];
	if (doc) return buildDocumentationResponse(technique, doc.getDocumentation());

	const description = TechniqueDescription[technique];
	const message = `Technique "${technique}" (${description}) does not have detailed best-practices documentation yet — proceed with general n8n knowledge.`;
	return { text: message, hasDocumentation: false, structured: { technique, message } };
}

/**
 * MCP tool that returns workflow design best-practices for a given workflow technique.
 * Sources guidance directly from `bestPracticesRegistry` in `@n8n/workflow-sdk`.
 */
export const createGetWorkflowBestPracticesTool = (
	user: User,
	telemetry: TelemetryProxy,
	// Experiment cleanup (171_gateway_credits_adoption_nudges)
	withModelSelection = false,
): ToolDefinition<ReturnType<typeof buildInputSchema>> => ({
	name: MCP_GET_WORKFLOW_BEST_PRACTICES_TOOL.toolName,
	config: {
		description: `Required planning step when building a workflow, and only then. Get best-practices guidance (recommended nodes, patterns, and common pitfalls) for a specific workflow technique before searching for nodes or writing code. Call once per relevant technique. Use technique="list" first if unsure which techniques apply.${
			withModelSelection
				? ` Exception: use technique="${MODEL_SELECTION_TECHNIQUE}" also for an existing workflow, when the user asks to compare models, switch a model, or lower the AI cost.`
				: ''
		}`,
		inputSchema: buildInputSchema(
			withModelSelection ? [...TECHNIQUE_CHOICES, MODEL_SELECTION_TECHNIQUE] : TECHNIQUE_CHOICES,
		),
		outputSchema,
		annotations: {
			title: MCP_GET_WORKFLOW_BEST_PRACTICES_TOOL.displayTitle,
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: async ({ technique }: { technique: Technique }) => {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: MCP_GET_WORKFLOW_BEST_PRACTICES_TOOL.toolName,
			parameters: { technique },
		};

		try {
			const response =
				technique === LIST_SENTINEL
					? buildListResponse(withModelSelection)
					: buildTechniqueResponse(technique);

			telemetryPayload.results = {
				success: true,
				data: {
					technique,
					hasDocumentation: response.hasDocumentation,
				},
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			return {
				content: [{ type: 'text', text: response.text }],
				structuredContent: response.structured,
			};
		} catch (error) {
			trackAndRethrowToolError(telemetry, telemetryPayload, error);
		}
	},
});
