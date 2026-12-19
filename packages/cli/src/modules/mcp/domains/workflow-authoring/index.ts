import {
	PUBLIC_API_IGNORED_NODE_FIELDS,
	UpdateWorkflowPublicDto,
	workflowIdParamSchema,
	workflowVersionDescriptionSchema,
	workflowVersionNameSchema,
} from '@n8n/api-types';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	LockedError,
	NotFoundError,
} from '@n8n/errors';
import { bestPracticesRegistry, WorkflowTechnique } from '@n8n/workflow-sdk/prompts/best-practices';
import {
	WORKFLOW_SDK_GUIDE,
	WORKFLOW_SDK_GUIDE_SECTIONS,
	type WorkflowSdkGuideSection,
} from '@n8n/workflow-sdk/prompts/sdk-reference';
import { calculateWorkflowChecksum, PROJECT_ROOT } from 'n8n-workflow';
import { z } from 'zod';

import { draft } from './draft';
import {
	type Call,
	operation,
	type Operation,
	OperationError,
	parseInput,
	permits,
} from '../../operation';

import { FolderNotFoundError } from '@/errors/folder-not-found.error';
import { isPolicyRefusal } from '@/policy/policy-violation.error';
import { createWorkflowEntityFromPayload } from '@/workflows/workflow-entity-mapper';

const code = z
	.string()
	.min(1)
	.max(1_000_000)
	.describe('Complete SDK source. End with export default workflow(...).');
const fields = {
	code,
	description: z.string().optional(),
	versionName: workflowVersionNameSchema,
	versionDescription: workflowVersionDescriptionSchema,
};

const example = `const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
const step = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'Pass Through' } });
export default workflow('example', 'Manual Test').add(start).to(step);`;
const setup = `## Leave a field for setup

Use a known resource or an expression when available. Never invent an ID or URL. If a resource locator supports list mode, use \`{ __rl: true, mode: 'list', value: placeholder('Select a document') }\` to leave it empty. Ask the user to select the resource in the indicated node and field before running the workflow.`;
const sections = Object.keys(WORKFLOW_SDK_GUIDE_SECTIONS) as WorkflowSdkGuideSection[];
const techniques = Object.values(WorkflowTechnique).filter((key) => bestPracticesRegistry[key]);
const read = {
	risk: 'read',
	scope: { anyOf: ['workflow:read', 'workflow:create', 'workflow:update'] },
	direct: true,
} as const;

const conflict =
	'This workflow changed. Call get_workflow, review the changes and apply your edits to the new draft.';

function saveError(error: unknown): never {
	if (error instanceof ConflictError) throw new OperationError(conflict);
	if (error instanceof LockedError) {
		throw new OperationError('The editor holds the write lock. Wait for editing to finish.');
	}
	if (isPolicyRefusal(error)) {
		throw new OperationError(
			'A policy blocked the save. Check the allowed nodes and credentials for this project.',
		);
	}
	if (error instanceof FolderNotFoundError) {
		throw new OperationError('Select a folder in the workflow project.');
	}
	if (error instanceof ForbiddenError || error instanceof NotFoundError) {
		throw new OperationError('Check your access to the workflow, project and folder.');
	}
	if (error instanceof BadRequestError) {
		throw new OperationError(
			'Check the workflow structure, project permissions and access to the selected credentials.',
		);
	}
	throw error;
}

function summary(saved: WorkflowEntity, warnings: string[]) {
	return {
		workflowId: saved.id,
		name: saved.name,
		versionId: saved.versionId,
		updatedAt: saved.updatedAt,
		warnings,
	};
}

const update = {
	risk: 'write',
	scope: { allOf: ['workflow:read', 'workflow:update'] },
	direct: true,
} as const;
const workflowId = workflowIdParamSchema.min(1);
const revision = z.strictObject({
	expectedVersionId: z.string().min(1),
	expectedUpdatedAt: z.iso.datetime(),
});
const jsonUpdate = revision.extend({
	params: z.strictObject({ workflowId }),
	body: UpdateWorkflowPublicDto.schema,
});

// Validate the full public DTO, but only advertise fields that the editor can write.
const jsonUpdateSchema = z.toJSONSchema(
	jsonUpdate.extend({
		body: UpdateWorkflowPublicDto.schema.pick({
			name: true,
			description: true,
			nodes: true,
			connections: true,
			settings: true,
			pinData: true,
			nodeGroups: true,
			parentFolderId: true,
		}),
	}),
	{ io: 'input', metadata: z.registry(), unrepresentable: 'any' },
);

async function updateDraft(
	call: Call,
	workflowId: string,
	expected: z.output<typeof revision>,
	build: () => ReturnType<typeof draft>,
	options: { parentFolderId?: string; versionName?: string; versionDescription?: string },
) {
	if (!permits(call, update.scope)) throw new OperationError('Operation not available.');
	const { user, ctx, signal, scopes } = call;
	const { WorkflowFinderService } = await import('@/workflows/workflow-finder.service.js');
	const current = await Container.get(WorkflowFinderService).findWorkflowForUser(
		workflowId,
		user,
		['workflow:read', 'workflow:update'],
		{ ctx },
	);
	if (!current) throw new OperationError('Workflow not found or not editable.');
	if (
		current.versionId !== expected.expectedVersionId ||
		current.updatedAt.getTime() !== Date.parse(expected.expectedUpdatedAt)
	) {
		throw new OperationError(conflict);
	}
	const { entity, warnings } = build();
	const { WorkflowService } = await import('@/workflows/workflow.service.js');
	const { CollaborationService } = await import('@/collaboration/collaboration.service.js');
	const collaboration = Container.get(CollaborationService);
	const expectedChecksum = await calculateWorkflowChecksum(current);
	let saved: WorkflowEntity;
	try {
		await collaboration.ensureWorkflowEditable(workflowId);
		signal.throwIfAborted();
		saved = await Container.get(WorkflowService).update(
			user,
			entity,
			workflowId,
			{
				...options,
				expectedChecksum,
				source: 'n8n-mcp',
				readOnlyNodeEdits: 'reject',
				unsentNodeFields: PUBLIC_API_IGNORED_NODE_FIELDS,
				publishIfActive: false,
				apiKeyScopes: scopes,
			},
			ctx,
		);
	} catch (error) {
		saveError(error);
	}
	await collaboration.broadcastWorkflowUpdate(workflowId, user.id);
	return summary(saved, warnings);
}

export function workflowAuthoring(): Operation[] {
	return [
		operation({
			...read,
			name: 'get_workflow_sdk_reference',
			description:
				'Read the n8n workflow SDK guide before writing code. Omit section for the complete guide and a working example.',
			input: z.strictObject({ section: z.enum(sections).optional() }),
			run: async (_, { section }) => {
				if (!section) return { reference: `${WORKFLOW_SDK_GUIDE}\n\n${setup}`, example };
				const guide = WORKFLOW_SDK_GUIDE_SECTIONS[section];
				const showSetup = section === 'nodes' || section === 'parameters';
				return { reference: showSetup ? `${guide}\n\n${setup}` : guide };
			},
		}),
		operation({
			...read,
			name: 'get_workflow_best_practices',
			description:
				'Get design advice for a workflow technique. Omit technique for general rules and available guides.',
			input: z.strictObject({ technique: z.enum(techniques).optional() }),
			run: async (_, { technique }) => ({
				guidance:
					(technique && bestPracticesRegistry[technique]?.getDocumentation()) ??
					WORKFLOW_SDK_GUIDE_SECTIONS.rules,
				techniques,
			}),
		}),
		operation({
			...read,
			name: 'validate_workflow',
			description:
				'Check SDK code and workflow structure without saving or running it. Credentials and policy are checked on save.',
			input: z.strictObject({ code }),
			run: async (_, { code }) => {
				try {
					const { entity, warnings } = draft(code);
					return {
						valid: true,
						name: entity.name,
						nodeCount: entity.nodes.length,
						errors: [],
						warnings,
					};
				} catch (error) {
					if (error instanceof OperationError) return { valid: false, errors: [error.message] };
					throw error;
				}
			},
		}),
		operation({
			name: 'create_workflow_from_code',
			description:
				'Create an unpublished workflow from n8n SDK code. Use get_workflow_sdk_reference and validate_workflow first. The server assigns the workflow ID. Defaults to your personal project.',
			risk: 'write',
			scope: 'workflow:create',
			direct: true,
			input: z.strictObject({
				...fields,
				projectId: z.string().min(1).optional(),
				folderId: z.string().min(1).optional(),
			}),
			run: async (
				{ user, ctx, signal },
				{ code, description, projectId, folderId, ...version },
			) => {
				const { entity, warnings } = draft(code, description);
				const { WorkflowCreationService } = await import(
					'@/workflows/workflow-creation.service.js'
				);
				signal.throwIfAborted();
				const saved = await Container.get(WorkflowCreationService)
					.createWorkflow(
						user,
						entity,
						{ source: 'n8n-mcp', projectId, parentFolderId: folderId, ...version },
						ctx,
					)
					.catch(saveError);
				return summary(saved, warnings);
			},
		}),
		{
			...update,
			name: 'update_workflow',
			description:
				'Replace a draft with workflow JSON. Copy versionId and updatedAt from get_workflow. Use publish_workflow separately. Settings can affect the live workflow. Omit parentFolderId to keep the folder or set it to null to move to the project root.',
			schema: jsonUpdateSchema,
			invoke: async (call, input) => {
				const { params, body, ...expected } = await parseInput(jsonUpdate, input);
				const { parentFolderId, shared: _shared, staticData: _staticData, ...payload } = body;
				return await updateDraft(
					call,
					params.workflowId,
					expected,
					() => ({ entity: createWorkflowEntityFromPayload(payload), warnings: [] }),
					{ parentFolderId: parentFolderId === null ? PROJECT_ROOT : parentFolderId },
				);
			},
		},
		operation({
			...update,
			name: 'update_workflow_from_code',
			description:
				'Replace the complete draft graph and name. Supply versionId and updatedAt from get_workflow. Use publish_workflow separately. Settings can affect the live workflow.',
			input: revision.extend({ ...fields, workflowId }),
			run: async (
				call,
				{ workflowId, code, description, versionName, versionDescription, ...expected },
			) =>
				await updateDraft(call, workflowId, expected, () => draft(code, description), {
					versionName,
					versionDescription,
				}),
		}),
	];
}
