import type { ValidationWarning } from '@n8n/ai-workflow-builder';
import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import {
	type OperationContext,
	type User,
	type SharedWorkflowRepository,
	WorkflowEntity,
} from '@n8n/db';
import { UserError } from '@n8n/errors';
import { hasGlobalScope } from '@n8n/permissions';
import {
	connectRequiredSubnodeInputs,
	describeAddedSubnodeConnection,
	resolveNodePorts,
	workflow as workflowBuilder,
	type ClearedSubnodeInput,
	type NodeJSON,
} from '@n8n/workflow-sdk';
import isEqual from 'lodash/isEqual';
import { UnrecognizedNodeTypeError } from 'n8n-core';
import {
	NodeConnectionTypes,
	STICKY_NODE_TYPE,
	type INode,
	type INodeType,
	type IWorkflowSettings,
	type INodeTypes,
} from 'n8n-workflow';
import { z } from 'zod';

import type { CollaborationService } from '@/collaboration/collaboration.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { DataTableUserOperations } from '@n8n/backend-module-data-table';
import type { McpPostSaveMetricsService } from '@/modules/mcp/mcp-post-save-metrics.service';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import type { TagService } from '@/services/tag.service';
import type { UrlService, TelemetryProxy } from '@n8n/backend-services';
import {
	dropInvalidWorkflowGroups,
	makeGetNodeTypeForGrouping,
	removeDefaultValues,
	resolveNodeWebhookIds,
} from '@/workflow-helpers';
import { isExpressionErrorWorkflowId, staticErrorWorkflowId } from '@/workflows/error-workflow-id';
import type { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import { assertExecutionTimeoutWithinMax } from '@/workflows/execution-timeout-validation';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import { rememberToolError } from '../../mcp-tool-error-reason';
import { buildInvalidAiToolSourceErrorResponse } from './connection-structure-check';
import { MCP_UPDATE_WORKFLOW_TOOL } from './constants';
import { validateCredentialReferences } from './credential-validation';
import { createHttpCredentialCheck, type ReadCredential } from './http-credential-warnings';
import {
	autoPopulateNodeCredentials,
	trackAutoassignOutcomes,
	type AutoAssignResult,
} from './credentials-auto-assign';
import { validateDataTableReferencesForUpdate } from './data-table-validation';
import { getErrorCode } from './error-code.utils';
import { sanitizeSkillsUsed, SKILLS_USED_PARAM_DESCRIPTION } from './skills-used';
import { summarizeUngroupedNodeNames, topLevelItemsWarning } from './top-level-items-warning';
import {
	buildUninstalledNodeWarnings,
	type FindUninstalledNodeTypes,
} from './uninstalled-node-warnings';
import {
	buildUpdateVersionMetadata,
	resolveVersionMetadata,
	VERSION_DESCRIPTION_GUIDANCE,
	VERSION_NAME_GUIDANCE,
	versionDescriptionInputSchema,
	versionNameInputSchema,
} from './version-metadata';
import {
	applyOperations,
	NON_FATAL_OPERATION_TYPES,
	partialUpdateOperationSchema,
	toWorkflowSlice,
	workflowSettingsObjectSchema,
	type ApplyOperationsSuccess,
	type PartialUpdateOperation,
	type SkippedOperation,
} from './workflow-operations';
import { USER_CALLED_MCP_TOOL_EVENT } from '../../mcp.constants';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../../mcp.types';
import {
	workflowMigrationFindingsSchema,
	type ReadWorkflowMigrationFindings,
} from '../migration-report/migration-report.utils';
import { getMcpWorkflow, validateMcpWorkflow } from '../workflow-validation.utils';

const MAX_OPERATIONS_PER_CALL = 100;

// JSON round-trip intentionally: we want the shape the DB would have stored,
// which drops `undefined` properties. `deepCopy` preserves them, breaking recovery.
// eslint-disable-next-line n8n-local-rules/no-json-parse-json-stringify
const normalize = (value: unknown) => JSON.parse(JSON.stringify(value ?? null));
const operationTypes = [
	'updateNodeParameters',
	'setNodeParameter',
	'addNode',
	'removeNode',
	'renameNode',
	'addConnection',
	'removeConnection',
	'setNodeCredential',
	'setNodePosition',
	'setNodeDisabled',
	'setNodeNotes',
	'setNodeSettings',
	'setWorkflowMetadata',
	'setWorkflowSettings',
	'addTags',
	'removeTags',
	'setNodeGroups',
	'addNodeGroup',
	'removeNodeGroup',
	'updateNodeGroup',
	'setNodePinData',
	'removeNodePinData',
] as const satisfies ReadonlyArray<PartialUpdateOperation['type']>;
// The `satisfies` above is what catches a renamed operation type in
// workflow-operations.ts at compile time, instead of silently leaving an
// implemented operation unreachable.
const operationTypeSchema = z.enum(operationTypes);
const GRAPH_OPERATION_TYPES: ReadonlySet<PartialUpdateOperation['type']> = new Set([
	'addNode',
	'removeNode',
	'renameNode',
	'updateNodeParameters',
	'setNodeParameter',
	'addConnection',
	'removeConnection',
	'setNodeCredential',
	'setNodePosition',
	'setNodeDisabled',
	'setNodeNotes',
	'setNodeGroups',
	'addNodeGroup',
	'removeNodeGroup',
	'updateNodeGroup',
	'setNodeSettings',
]);
// A factory, not a shared instance: reusing one Zod instance across two
// properties makes the JSON Schema generator dedupe the second occurrence into
// a `$ref` to a `#/properties/...` path, which strict MCP clients cannot
// resolve. Mirrors `positionSchema` in workflow-operations.ts.
const positionInputSchema = () => z.array(z.number()).length(2).describe('Canvas [x, y].');
const credentialsInputSchema = z.record(
	z.string(),
	z.object({ id: z.string().optional(), name: z.string() }),
);
const nodeInputSchema = z.object({
	name: z.string().describe('Unique node name.'),
	type: z.string().describe('Node type, e.g. "n8n-nodes-base.set".'),
	typeVersion: z.number(),
	parameters: z.record(z.string(), z.unknown()).optional(),
	position: positionInputSchema().optional(),
	credentials: credentialsInputSchema.optional(),
	disabled: z.boolean().optional(),
	notes: z.string().optional(),
	notesInFlow: z.boolean().optional(),
	id: z.string().optional(),
});
const nodeSettingsInputSchema = z.object({
	onError: z
		.enum(['stopWorkflow', 'continueRegularOutput', 'continueErrorOutput'])
		.optional()
		.describe(
			'Error behavior. "continueErrorOutput" appends an error output after the node\'s regular outputs — index 1 on a single-output node such as HTTP Request. Wire that branch with an addConnection operation whose sourceIndex is that index.',
		),
	retryOnFail: z.boolean().optional(),
	maxTries: z.number().int().min(2).max(5).optional(),
	waitBetweenTries: z.number().int().min(0).max(5000).optional(),
	alwaysOutputData: z.boolean().optional(),
	executeOnce: z.boolean().optional(),
});
// Published (loose) shape for the `settings` field. It is the superset of the
// node-level keys (setNodeSettings) and workflow-level keys
// (setWorkflowSettings); there is no key overlap. The discriminated union in
// workflow-operations.ts enforces the correct subset per operation type — this
// only governs what the MCP client sees and which keys survive input parsing.
const combinedSettingsInputSchema = z
	.object({
		...nodeSettingsInputSchema.shape,
		...workflowSettingsObjectSchema.shape,
	})
	.describe(
		'Settings to write. For setNodeSettings use the node-level keys (onError, retryOnFail, maxTries, waitBetweenTries, alwaysOutputData, executeOnce). For setWorkflowSettings use the workflow-level keys (errorWorkflow, timezone, executionOrder, saveExecutionProgress, saveManualExecutions, saveDataErrorExecution, saveDataSuccessExecution, executionTimeout, timeSavedPerExecution, callerPolicy, callerIds). Provide only the keys for the operation you are running.',
	);
const operationInputSchema = z
	.object({
		type: operationTypeSchema.describe('Operation type.'),
		nodeName: z.string().optional().describe('For node-targeted ops.'),
		node: nodeInputSchema.optional().describe('For addNode.'),
		parameters: z.record(z.string(), z.unknown()).optional().describe('For updateNodeParameters.'),
		replace: z.boolean().optional().describe('For updateNodeParameters; default false.'),
		path: z
			.string()
			.min(1)
			.optional()
			.describe('For setNodeParameter; JSON Pointer path, e.g. "/jsCode" or "/options/timeout".'),
		value: z.unknown().optional().describe('For setNodeParameter.'),
		oldName: z.string().optional().describe('For renameNode.'),
		newName: z.string().optional().describe('For renameNode or updateNodeGroup.'),
		source: z.string().optional().describe('For connection ops.'),
		target: z.string().optional().describe('For connection ops.'),
		sourceIndex: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'For connection ops; which output of the source node the connection starts from. Default 0, the first output. Use it to wire a branch: on an If node the false branch is index 1, and onError "continueErrorOutput" appends an error output after the regular ones (index 1 on a single-output node such as HTTP Request, index 2 on an If node). This is the only field that selects an output.',
			),
		targetIndex: z
			.number()
			.int()
			.nonnegative()
			.optional()
			.describe(
				'For connection ops; which input of the target node the connection ends at. Default 0.',
			),
		connectionType: z.string().optional().describe('For connection ops; default "main".'),
		credentialKey: z.string().optional().describe('For setNodeCredential.'),
		credentialId: z.string().optional().describe('For setNodeCredential.'),
		credentialName: z.string().optional().describe('For setNodeCredential.'),
		position: positionInputSchema().optional().describe('For setNodePosition.'),
		disabled: z.boolean().optional().describe('For setNodeDisabled.'),
		notes: z
			.string()
			.optional()
			.describe(
				'For setNodeNotes; replaces the note on the node (Settings > Notes). Pass "" to clear it.',
			),
		notesInFlow: z
			.boolean()
			.optional()
			.describe('For setNodeNotes; if true, show the note as a subtitle under the node.'),
		settings: combinedSettingsInputSchema
			.optional()
			.describe('For setNodeSettings or setWorkflowSettings.'),
		name: z
			.string()
			.max(128)
			.optional()
			.describe('For setWorkflowMetadata (workflow name) or addNodeGroup (group name).'),
		description: z
			.string()
			.max(255)
			.optional()
			.describe('For setWorkflowMetadata, addNodeGroup, or updateNodeGroup.'),
		names: z.array(z.string()).optional().describe('For addTags / removeTags.'),
		nodeGroups: z
			.array(
				z.object({
					id: z.string().optional(),
					name: z.string(),
					nodeNames: z.array(z.string()),
					description: z.string().optional(),
				}),
			)
			.optional()
			.describe(
				'For setNodeGroups. Replaces all node groups; pass [] to clear. Group members are node names, not ids.',
			),
		groupName: z.string().optional().describe('For removeNodeGroup / updateNodeGroup.'),
		nodeNames: z
			.array(z.string())
			.optional()
			.describe('For addNodeGroup / updateNodeGroup; group member node names.'),
		id: z.string().optional().describe('For addNodeGroup; group id, generated if omitted.'),
		items: z
			.array(z.record(z.string(), z.unknown()))
			.optional()
			.describe(
				'For setNodePinData; output items saved as the node\'s pinned data, e.g. [{"json": {"id": "1"}}]. Replaces the existing pin on that node.',
			),
	})
	// Strict, so a field this schema does not declare fails the call instead of
	// being stripped. Stripping made the tool report success for an operation it
	// never ran: a guessed output-index field (e.g. sourceOutput) vanished and
	// the connection was wired from output 0.
	.strict()
	.describe('Workflow update operation. Provide fields matching type.');
type OperationInput = {
	type: (typeof operationTypes)[number];
	[key: string]: unknown;
};
const strictOperationsSchema = z.array(partialUpdateOperationSchema);
function parseStrictOperations(operations: OperationInput[]): PartialUpdateOperation[] {
	const parsed = strictOperationsSchema.safeParse(operations);
	if (parsed.success) {
		return parsed.data;
	}
	const details = parsed.error.issues
		.map(({ path, message }) => {
			const [index, ...rest] = path;
			if (typeof index === 'number') {
				return `operation ${index}${rest.length ? `.${rest.join('.')}` : ''}: ${message}`;
			}
			return `${path.length ? path.join('.') : 'operations'}: ${message}`;
		})
		.join('; ');
	throw new UserError(`Invalid operations: ${details}`);
}

const NON_FATAL_OPERATION_TYPES_LIST = [...NON_FATAL_OPERATION_TYPES].join(', ');
const TOOL_DESCRIPTION = `Atomically update an existing workflow with operation objects. Edits nodes/connections and also workflow-level settings via setWorkflowSettings — including the error workflow that runs automatically on failure to send alerts (e.g. when a user asks to "add error handling" or "notify me if this breaks"). Pass skillsUsed if n8n skills were used. Node-group operations (${NON_FATAL_OPERATION_TYPES_LIST}) are the one exception to "atomically": an invalid one is skipped and reported in skippedOperations instead of aborting the whole update. Separately, if other edits in the batch make an existing group invalid, that group is removed and reported in removedGroups.`;
const inputSchema = {
	workflowId: z.string().describe('The ID of the workflow to update.'),
	skillsUsed: z.array(z.string()).optional().describe(SKILLS_USED_PARAM_DESCRIPTION),
	operations: z
		.array(operationInputSchema)
		.min(1)
		.max(MAX_OPERATIONS_PER_CALL)
		.describe(
			`Ordered operations to apply atomically (max ${MAX_OPERATIONS_PER_CALL}). If any op fails, nothing is saved — except node-group operations (${NON_FATAL_OPERATION_TYPES_LIST}): an invalid one is skipped and reported in skippedOperations, while the rest of the batch still saves. An existing group that these ops leave invalid is removed and reported in removedGroups.`,
		),
	versionName: versionNameInputSchema.describe(
		`Short title of what this update changes, shown in the workflow's version history (e.g. "Added Slack failure alert"). ${VERSION_NAME_GUIDANCE}`,
	),
	versionDescription: versionDescriptionInputSchema.describe(
		`Detailed description of what this update changes, shown in the version history below the title. ${VERSION_DESCRIPTION_GUIDANCE}`,
	),
} satisfies z.ZodRawShape;
// The MCP SDK publishes this schema with `additionalProperties: false` and
// validates `structuredContent` against it on every response. Success returns
// the full payload below; the error path returns only `{ error }`. To keep
// both shapes valid under strict clients, the success fields are optional and
// `error` is a declared, optional property — otherwise a thrown handler error
// surfaces as an opaque `-32602` schema mismatch instead of the real message.
const outputSchema = {
	workflowId: z.string().optional(),
	name: z.string().optional(),
	nodeCount: z.number().optional(),
	url: z.string().optional(),
	appliedOperations: z
		.number()
		.optional()
		.describe(
			'Number of submitted operations that were applied. See skippedOperations for any that were not.',
		),
	autoAssignedCredentials: z
		.array(
			z.object({
				nodeName: z.string(),
				credentialName: z.string(),
				credentialType: z.string(),
				source: z.enum(['user', 'aiGateway']).optional(),
			}),
		)
		.optional()
		.describe('Credentials auto-assigned to nodes that were added in this update.'),
	validationWarnings: z
		.array(
			z.object({
				code: z.string(),
				message: z.string(),
				nodeName: z.string().optional(),
				preExisting: z
					.boolean()
					.optional()
					.describe(
						'True when the same warning already existed before this update — it was not caused by these operations.',
					),
			}),
		)
		.optional()
		.describe(
			'Graph and JSON validation warnings on the resulting workflow. Warnings marked preExisting (also tagged [pre-existing] in the message) were already present before this update; only self-correct the rest on the next call.',
		),
	skippedOperations: z
		.array(
			z.object({
				opIndex: z.number(),
				type: z.string(),
				reason: z.string(),
			}),
		)
		.optional()
		.describe(
			'Submitted group operations that did not take effect: either invalid, or their group broke the group rules.',
		),
	removedGroups: z
		.array(
			z.object({
				groupName: z.string(),
				reason: z.string(),
			}),
		)
		.optional()
		.describe(
			'Existing groups this update made invalid and removed. Repair them before you report the workflow as done.',
		),
	settings: z
		.record(z.string(), z.unknown())
		.optional()
		.describe(
			'Resulting workflow-level settings after the update. Present only when a setWorkflowSettings operation ran. Reflects server-side cleanup (e.g. "DEFAULT" values are removed).',
		),
	error: z
		.string()
		.optional()
		.describe('Error message explaining why the update failed. Present only on failure.'),
	errorCode: z.string().optional().describe('Machine-readable error code.'),
	note: z.string().optional(),
	migrationFindings: workflowMigrationFindingsSchema.optional(),
} satisfies z.ZodRawShape;
/**
 * The success payload, derived from `outputSchema` so the handler cannot build a
 * field the published schema does not declare. That matters because the MCP SDK
 * validates `structuredContent` against the schema on every response, so an
 * undeclared field turns a successful update into an opaque `-32602`.
 */
type UpdateWorkflowOutput = z.infer<z.ZodObject<typeof outputSchema>>;

/**
 * Validates a freshly-set `errorWorkflow` reference. Throws a teaching-oriented
 * error when the value is an expression, or when the target does not exist / is
 * inaccessible, has no active Error Trigger node, or cannot be called by this
 * workflow due to its sub-workflow caller policy — each of which would otherwise
 * silently prevent the error workflow from running on failure. A 'DEFAULT' /
 * cleared value skips the check.
 */
async function assertErrorWorkflowIsUsable({
	errorWorkflowId,
	parentWorkflowId,
	parentEngineType,
	user,
	workflowFinderService,
	errorWorkflowValidationService,
}: {
	errorWorkflowId: string | undefined;
	parentWorkflowId: string;
	parentEngineType: IWorkflowSettings['engineType'];
	user: User;
	workflowFinderService: WorkflowFinderService;
	errorWorkflowValidationService: ErrorWorkflowValidationService;
}): Promise<void> {
	// The setting is never evaluated — an expression is used as a literal workflow
	// id, so the handler would never run. Caught before `staticErrorWorkflowId`,
	// which reports "no id to validate" for an expression and a cleared value alike.
	if (isExpressionErrorWorkflowId(errorWorkflowId)) {
		throw new UserError(
			`errorWorkflow does not accept expressions, and '${errorWorkflowId}' would be stored as a literal workflow ID that never matches, so the error workflow would never run. Pass a plain workflow ID (find one with search_workflows), or "DEFAULT" to clear it.`,
		);
	}

	const staticId = staticErrorWorkflowId(errorWorkflowId);
	if (!staticId) return;

	const errorWorkflow = await workflowFinderService.findWorkflowForUser(staticId, user, [
		'workflow:read',
	]);
	if (errorWorkflow) validateMcpWorkflow(errorWorkflow);

	const problem = await errorWorkflowValidationService.findProblem({
		errorWorkflowId: staticId,
		parentWorkflowId,
		parentEngineType,
		user,
	});

	if (!problem) return;

	switch (problem.reason) {
		case 'not-found':
			throw new UserError(
				`Error workflow '${staticId}' was not found or you do not have access to it. Find a valid workflow ID with search_workflows, or create an error-handler workflow first.`,
			);
		case 'not-published':
			throw new UserError(
				`Error workflow '${problem.name}' (${staticId}) has no published version, so n8n cannot run it when this workflow fails. Publish that workflow first (publish_workflow), then set it as the error workflow.`,
			);
		case 'no-error-trigger':
			throw new UserError(
				`The published version of workflow '${problem.name}' (${staticId}) has no active Error Trigger node, so it would never run when this workflow fails. Add an Error Trigger node (${problem.errorTriggerType}) and publish it, pick a different error workflow, or create a new error-handler workflow.`,
			);
		case 'caller-policy':
			throw new UserError(
				`Error workflow '${problem.name}' (${staticId}) cannot be called by this workflow because of its caller policy, so n8n would block it at runtime. Update that workflow's settings ("This workflow can be called by …") to allow this one — set it to any workflow, or add this workflow to its allowlist — or pick a different error workflow.`,
			);
		case 'engine-mismatch':
			throw new UserError(
				`Error workflow '${problem.name}' (${staticId}) runs on engine v1, and this workflow runs on engine v2, so n8n would not run it when this workflow fails. Pick an error workflow that runs on engine v2 (find one with search_workflows).`,
			);
	}
}

/**
 * When callerPolicy is 'workflowsFromAList', callerIds must list at least one
 * workflow ID — otherwise no workflow can call this one as a sub-workflow.
 * Operates on the effective (merged) settings, so a partial update that sets
 * only one of the two fields is validated against the final state.
 */
function assertCallerPolicyConsistent(settings: IWorkflowSettings | undefined): void {
	if (settings?.callerPolicy !== 'workflowsFromAList') {
		return;
	}

	const callerIds = (settings.callerIds ?? '')
		.split(',')
		.map((id) => id.trim())
		.filter((id) => id.length > 0);

	if (callerIds.length === 0) {
		throw new UserError(
			'callerPolicy "workflowsFromAList" requires callerIds — a comma-separated list of workflow IDs allowed to call this workflow. Without it, no workflow can call this one. Provide callerIds, or choose a different callerPolicy.',
		);
	}
}

/**
 * The dependencies these guards need. Separated from the per-call data so a call site
 * shows what is being validated, not the plumbing it takes to validate it. Note
 * the leaf guards above still take primitives rather than `globalConfig` — this
 * type is the boundary where that unpacking happens, not a licence to pass config
 * around.
 */
type WorkflowSettingsGuardDependencies = {
	user: User;
	globalConfig: GlobalConfig;
	workflowFinderService: WorkflowFinderService;
	errorWorkflowValidationService: ErrorWorkflowValidationService;
};

/**
 * Runs the workflow-level settings validations that only apply when this batch
 * actually touched the setting in question — so a partial edit isn't rejected
 * for pre-existing state, and a value set in one operation can be satisfied by
 * another operation of the same batch (or by what is already on the workflow).
 *
 * Takes the effective (post-apply) settings, and throws on the first violation.
 * Check order is part of the contract: error workflow, then caller policy, then
 * execution timeout.
 */
async function assertWorkflowSettingsValid(
	{
		strictOperations,
		settings,
		workflowId,
	}: {
		strictOperations: PartialUpdateOperation[];
		settings: IWorkflowSettings | undefined;
		workflowId: string;
	},
	{
		user,
		globalConfig,
		workflowFinderService,
		errorWorkflowValidationService,
	}: WorkflowSettingsGuardDependencies,
): Promise<void> {
	// Validate a freshly-set error workflow so the agent can self-correct in
	// context: the target must exist, be accessible, and contain an Error
	// Trigger node — otherwise it would silently never run on failure.
	const setsErrorWorkflow = strictOperations.some(
		(op) => op.type === 'setWorkflowSettings' && op.settings.errorWorkflow !== undefined,
	);

	if (setsErrorWorkflow) {
		await assertErrorWorkflowIsUsable({
			errorWorkflowId: settings?.errorWorkflow,
			parentWorkflowId: workflowId,
			parentEngineType: settings?.engineType,
			user,
			workflowFinderService,
			errorWorkflowValidationService,
		});
	}

	// Validate the effective (merged) caller policy, but only when this batch
	// touched it — so a partial edit isn't rejected for pre-existing state, and
	// `callerPolicy` set in one op can be satisfied by `callerIds` already on
	// the workflow (or set in another op of the same batch).
	const setsCallerConfig = strictOperations.some(
		(op) =>
			op.type === 'setWorkflowSettings' &&
			(op.settings.callerPolicy !== undefined || op.settings.callerIds !== undefined),
	);

	if (setsCallerConfig) {
		assertCallerPolicyConsistent(settings);
	}

	const setsExecutionTimeout = strictOperations.some(
		(op) => op.type === 'setWorkflowSettings' && op.settings.executionTimeout !== undefined,
	);

	if (setsExecutionTimeout) {
		assertExecutionTimeoutWithinMax(settings?.executionTimeout, globalConfig.executions.maxTimeout);
	}
}

/**
 * A settings change on a published workflow makes WorkflowService.update
 * reactivate it *after* persisting (activateWorkflow → requires
 * workflow:publish). Without this preflight, a user with edit-but-not-publish
 * access would persist the settings and only then fail activation, breaking the
 * update tool's atomicity and leaving the running version stale.
 *
 * The guards below must stay ahead of the `await`: a global publish scope
 * already guarantees access, so instance owners/admins (the common MCP case)
 * and every node-only edit skip the DB lookup entirely, and we only probe when
 * the permission could come from a project/resource role.
 */
async function assertPublishAllowedForSettingsChange(
	{
		hasSettingsOperations,
		activeVersionId,
		workflowId,
	}: {
		hasSettingsOperations: boolean;
		activeVersionId: string | null | undefined;
		workflowId: string;
	},
	{
		user,
		workflowFinderService,
	}: Pick<WorkflowSettingsGuardDependencies, 'user' | 'workflowFinderService'>,
): Promise<void> {
	if (!hasSettingsOperations) {
		return;
	}

	if (!activeVersionId) {
		return;
	}

	if (hasGlobalScope(user, 'workflow:publish')) {
		return;
	}

	const canPublish = await workflowFinderService.findWorkflowHeadForUser(workflowId, user, [
		'workflow:publish',
	]);

	if (!canPublish) {
		throw new UserError(
			'Changing settings on a published workflow reactivates it, which requires publish permission. Your account can edit but not publish this workflow. Ask the owner for publish access, or unpublish the workflow first.',
		);
	}
}

// LLM-supplied tag batches routinely repeat a name in different casings; collapse
// those (first-seen case wins) before hitting the tag API. Tag names are
// case-sensitively unique, so this is an MCP-only semantic — the service itself
// treats case-variant names as distinct tags.
function dedupeNamesPreservingCase(names: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];

	for (const raw of names) {
		const trimmed = raw.trim();

		if (trimmed.length === 0) {
			continue;
		}
		const key = trimmed.toLowerCase();

		if (seen.has(key)) {
			continue;
		}

		seen.add(key);
		result.push(trimmed);
	}

	return result;
}

function haveSameTagNames(
	actualTags: Array<{ name: string }> | undefined,
	expectedTagNames: string[] | undefined,
): boolean {
	if (!actualTags || !expectedTagNames) {
		return false;
	}

	// expectedTagNames still carries the raw LLM-supplied names (with possible
	// surrounding whitespace and case-duplicates). The tag service normalizes
	// them via `dedupeNamesPreservingCase` before persisting, so comparing the
	// raw input against canonical persisted names would always report a mismatch
	// after a successful save — false negative in the recovery check.
	return isEqual(
		actualTags.map((tag) => tag.name).sort(),
		dedupeNamesPreservingCase(expectedTagNames).sort(),
	);
}

// Renames are followed so the key matches the node's name in the post-apply
// workflow.
function collectTouchedNodes(operations: PartialUpdateOperation[]): Map<string, number> {
	const touched = new Map<string, number>();
	const recordTouch = (name: string, opIndex: number) => {
		if (!touched.has(name)) {
			touched.set(name, opIndex);
		}
	};

	for (let i = 0; i < operations.length; i++) {
		const op = operations[i];

		if (op.type === 'addNode') {
			recordTouch(op.node.name, i);
		} else if (op.type === 'updateNodeParameters' || op.type === 'setNodeParameter') {
			recordTouch(op.nodeName, i);
		} else if (op.type === 'renameNode') {
			const idx = touched.get(op.oldName);

			if (idx !== undefined) {
				touched.delete(op.oldName);
				touched.set(op.newName, idx);
			}
		} else if (op.type === 'removeNode') {
			touched.delete(op.nodeName);
		}
	}

	return touched;
}

/**
 * How many operations had no effect, so `appliedOperations` can discount them.
 *
 * An operation counts only if *all* the groups it produced were skipped or
 * dropped: one `setNodeGroups` can define several groups and still apply the
 * rest after losing one.
 *
 * Known imprecision: each group remembers only the last operation that touched
 * it, so in an `addNodeGroup` + `updateNodeGroup` batch on the same dropped
 * group only the second operation is discounted.
 */
const countOperationsWithNoEffect = (
	skippedOperations: Array<Pick<SkippedOperation, 'opIndex'>>,
	groupOperations: ApplyOperationsSuccess['groupOperations'],
): number => {
	const producedPerOp = new Map<number, number>();

	for (const { opIndex } of Object.values(groupOperations)) {
		producedPerOp.set(opIndex, (producedPerOp.get(opIndex) ?? 0) + 1);
	}

	const skippedPerOp = new Map<number, number>();

	for (const { opIndex } of skippedOperations) {
		skippedPerOp.set(opIndex, (skippedPerOp.get(opIndex) ?? 0) + 1);
	}

	let count = 0;

	for (const [opIndex, skipped] of skippedPerOp) {
		if (skipped >= (producedPerOp.get(opIndex) ?? 0)) {
			count++;
		}
	}

	return count;
};

const isTagOperation = (op: PartialUpdateOperation) =>
	op.type === 'addTags' || op.type === 'removeTags';

const isSettingsOperation = (op: PartialUpdateOperation) => op.type === 'setWorkflowSettings';

const setsNodePosition = (op: PartialUpdateOperation) =>
	op.type === 'setNodePosition' || (op.type === 'addNode' && op.node.position !== undefined);

/**
 * Operations that cannot leave a required subnode input unsatisfied: they touch
 * neither connections nor the parameters a conditional `inputs` expression reads.
 * Node-level execution settings qualify, since `inputs` only sees `$parameter`.
 */
const GRAPH_NEUTRAL_OPERATIONS = new Set<PartialUpdateOperation['type']>([
	'addTags',
	'removeTags',
	'setNodeSettings',
	'setWorkflowSettings',
	'setWorkflowMetadata',
	'addNodeGroup',
	'removeNodeGroup',
	'updateNodeGroup',
	'setNodeGroups',
	'setNodePosition',
	'setNodeNotes',
	'setNodePinData',
	'removeNodePinData',
]);

const touchesGraph = (op: PartialUpdateOperation) => !GRAPH_NEUTRAL_OPERATIONS.has(op.type);

/**
 * Group rules depend on how the workflow looks after the whole batch, so they
 * are checked once here rather than per operation. A broken group is dropped
 * and reported; the update still goes through.
 *
 * NOT PURE: `dropInvalidWorkflowGroups` removes the offending groups from
 * `result.workflow.nodeGroups` **in place**, and that mutation is what
 * `buildWorkflowUpdateEntity` later persists. `result` must be passed by
 * reference — cloning it makes the dropped groups silently come back.
 */
function resolveNodeGroupViolations(
	result: ApplyOperationsSuccess,
	nodeTypes: INodeTypes,
): {
	skippedOperations: SkippedOperation[];
	removedGroups: Array<{ groupName: string; reason: string }>;
	nodeGroupsNeedPersisting: boolean;
} {
	const skippedOperations: SkippedOperation[] = [...result.skippedOperations];
	// Groups the batch never asked for, removed because these operations made
	// them invalid. Reported apart from skippedOperations: no submitted
	// operation failed here, an existing group was destroyed as a side effect.
	const removedGroups: Array<{ groupName: string; reason: string }> = [];

	// Two passes, ordered by blame: an overlap between a new and an existing group
	// makes the validator flag both, so the batch's own groups go first and the
	// innocent existing one survives the re-check. `groupOperations` records which
	// groups this batch touched, not which one caused a given violation — two group
	// ops that collide take each other down.
	const getNodeType = makeGetNodeTypeForGrouping(nodeTypes);
	const violations = [
		...dropInvalidWorkflowGroups(
			result.workflow,
			getNodeType,
			(violation) => result.groupOperations[violation.groupId] !== undefined,
		),
		...dropInvalidWorkflowGroups(result.workflow, getNodeType),
	];

	for (const violation of violations) {
		const requestedBy = result.groupOperations[violation.groupId];

		if (requestedBy) {
			skippedOperations.push({ ...requestedBy, reason: violation.message });
		} else {
			removedGroups.push({
				groupName: violation.groupName,
				reason: violation.message,
			});
		}
	}

	return {
		skippedOperations,
		removedGroups,
		// A violation found here always changes what must be persisted, even if
		// no group op ran this batch — otherwise the omitted `nodeGroups` key
		// falls back to preserve-on-omit and the still-invalid stored groups get
		// re-validated (and rejected) by WorkflowService.update right after.
		nodeGroupsNeedPersisting: violations.length > 0 || result.nodeGroupsChanged,
	};
}

const isStickyNote = (node: INode) => node.type === STICKY_NODE_TYPE;

/**
 * Reserve space for collapsed groups only if the stored canvas still has the SDK
 * layout, with the stored groups or with no groups. Groups saved before this
 * check have the layout with no groups. Sticky notes stay where they are.
 */
async function layoutUpdatedGroups(
	workflow: ApplyOperationsSuccess['workflow'],
	stored: WorkflowEntity,
	nodeTypes: INodeTypes,
) {
	const layout = async (
		{ name, nodes, connections }: Pick<WorkflowEntity, 'name' | 'nodes' | 'connections'>,
		nodeGroups: ApplyOperationsSuccess['workflow']['nodeGroups'],
	) => {
		// Sticky notes do not move other nodes. The SDK treats any saved position as
		// fixed, so omit positions on the layout copy.
		const unpositioned = nodes
			.filter((node) => !isStickyNote(node))
			.map(({ position: _position, ...node }) => node as NodeJSON);
		const nodePorts = await resolveNodePorts({ name, nodes: unpositioned, connections }, nodeTypes);
		const json = workflowBuilder
			.fromJSON({ name, nodes: unpositioned, connections, nodeGroups })
			.toJSON({ tidyUp: true, nodePorts });
		return new Map(json.nodes.map((node) => [node.name, node.position]));
	};
	const matches = (positions: Awaited<ReturnType<typeof layout>>) =>
		stored.nodes.every(
			(node) => isStickyNote(node) || isEqual(node.position, positions.get(node.name)),
		);

	if (
		!matches(await layout(stored, stored.nodeGroups)) &&
		!matches(await layout(stored, undefined))
	) {
		return;
	}

	const updated = await layout(workflow, workflow.nodeGroups);
	for (const node of workflow.nodes) {
		node.position = updated.get(node.name) ?? node.position;
	}
}

/**
 * Assembles the entity handed to `WorkflowService.update`. Every conditional
 * spread below is load-bearing: an omitted key means "leave what is stored
 * alone", while writing `undefined` would create an own property and change
 * what TypeORM sees.
 */
function buildWorkflowUpdateEntity({
	workflow,
	existingMeta,
	hasSettingsOperations,
	hasNonTagOperations,
	nodeGroupsNeedPersisting,
	pinDataChanged,
}: {
	workflow: ApplyOperationsSuccess['workflow'];
	existingMeta: WorkflowEntity['meta'];
	hasSettingsOperations: boolean;
	hasNonTagOperations: boolean;
	nodeGroupsNeedPersisting: boolean;
	pinDataChanged: boolean;
}): WorkflowEntity {
	const workflowUpdateData = new WorkflowEntity();
	Object.assign(workflowUpdateData, {
		name: workflow.name,
		...(workflow.description !== undefined ? { description: workflow.description } : {}),
		nodes: workflow.nodes,
		connections: workflow.connections,
		// Only attach settings when a settings op ran, so node-only edits
		// don't re-save (and re-clean) the existing settings object.
		...(hasSettingsOperations ? { settings: workflow.settings } : {}),
		// Only persist nodeGroups when they actually need to change (a group op
		// ran, removing a node pruned a group, or the structural check above
		// dropped a group some other op invalidated); otherwise omit the key so
		// WorkflowService preserves the existing groups (preserve-on-omit).
		...(nodeGroupsNeedPersisting ? { nodeGroups: workflow.nodeGroups } : {}),
		// pinData is stored as a whole, so send the full map only when a pin was
		// set, removed, or moved by a rename; otherwise the stored pins stay as is.
		...(pinDataChanged ? { pinData: workflow.pinData ?? {} } : {}),
		meta: hasNonTagOperations
			? {
					...(existingMeta ?? {}),
					aiBuilderAssisted: true,
					builderVariant: 'mcp',
				}
			: (existingMeta ?? {}),
	});

	return workflowUpdateData;
}

/**
 * Builds the telemetry payload. The caller keeps the returned object and mutates
 * `.results` on it later — from the success path, from the catch, and from
 * `buildInvalidAiToolSourceErrorResponse`, which tracks by reference — so it must
 * stay a plain mutable object held outside the handler's `try`.
 *
 * Reads the raw `operations`, not the parsed ones: the payload is built before
 * parsing so a parse failure is still reported.
 */
function buildUpdateTelemetryPayload({
	userId,
	workflowId,
	operations,
	sanitizedSkillsUsed,
	versionName,
	versionDescription,
}: {
	userId: string;
	workflowId: string;
	operations: OperationInput[];
	sanitizedSkillsUsed: string[] | undefined;
	versionName?: string;
	versionDescription?: string;
}): UserCalledMCPToolEventPayload {
	return {
		user_id: userId,
		tool_name: MCP_UPDATE_WORKFLOW_TOOL.toolName,
		parameters: {
			workflowId,
			// Spread, not `skillsUsed: sanitizedSkillsUsed` — the key must be absent
			// when unset, not present-but-undefined.
			...(sanitizedSkillsUsed !== undefined ? { skillsUsed: sanitizedSkillsUsed } : {}),
			opCount: operations.length,
			opTypes: operations.map((op) => op.type),
			hasVersionName: !!versionName,
			hasVersionDescription: !!versionDescription,
		},
	};
}

/**
 * Auto-assigns credentials to the nodes this batch added.
 *
 * `autoPopulateNodeCredentials` mutates the node objects in place, and that is how
 * the assigned credentials reach the saved entity — so the nodes passed in must be
 * the very same references held by `workflowUpdateData.nodes`. Copying them makes
 * auto-assignment silently never persist while still reporting assignments.
 */
async function autoAssignCredentialsForAddedNodes(
	{
		workflowUpdateData,
		addedNodeNames,
		projectId,
	}: {
		workflowUpdateData: WorkflowEntity;
		addedNodeNames: string[];
		projectId: string;
	},
	{
		user,
		nodeTypes,
		credentialsService,
		aiGatewayService,
	}: {
		user: User;
		nodeTypes: INodeTypes;
		credentialsService: CredentialsService;
		aiGatewayService: AiGatewayService;
	},
): Promise<AutoAssignResult> {
	if (addedNodeNames.length === 0) {
		return { assignments: [], skippedHttpNodes: [], outcomes: [] };
	}

	const addedNodeSet = new Set(addedNodeNames);
	const addedNodes = workflowUpdateData.nodes.filter((n) => addedNodeSet.has(n.name));

	return await autoPopulateNodeCredentials(
		{ ...workflowUpdateData, nodes: addedNodes },
		user,
		nodeTypes,
		credentialsService,
		projectId,
		aiGatewayService,
	);
}

function createNodeTypesIgnoringUnloadedExistingTypes(
	nodeTypes: INodeTypes,
	existingNodes: INode[],
): INodeTypes {
	const existingNodeTypeNames = new Set(existingNodes.map((node) => node.type));

	return {
		getByName: (nodeType) => nodeTypes.getByName(nodeType),
		getKnownTypes: () => nodeTypes.getKnownTypes(),
		getByNameAndVersion: (nodeType, version) => {
			try {
				return nodeTypes.getByNameAndVersion(nodeType, version);
			} catch (error) {
				if (error instanceof UnrecognizedNodeTypeError && existingNodeTypeNames.has(nodeType)) {
					return undefined as unknown as INodeType;
				}
				throw error;
			}
		},
	};
}

function isUnloadedNodeType(node: INode, nodeTypes: INodeTypes): boolean {
	try {
		nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
	} catch (error) {
		if (error instanceof UnrecognizedNodeTypeError) return true;
	}
	return false;
}

function assertAddedNodeTypesLoaded(addedNodes: INode[], nodeTypes: INodeTypes): void {
	const unloadedNode = addedNodes.find((node) => isUnloadedNodeType(node, nodeTypes));
	if (unloadedNode) {
		throw Object.assign(
			new UserError(
				`Cannot add node '${unloadedNode.name}': this instance does not load the node type '${unloadedNode.type}'. Check the type name, or use a node type that this instance has.`,
			),
			{ errorCode: 'UNRECOGNIZED_NODE_TYPE' },
		);
	}
}

function buildUnloadedNodeTypeWarnings(
	nodes: INode[],
	nodeTypes: INodeTypes,
): Array<ValidationWarning & { preExisting: true }> {
	return nodes
		.filter((node) => isUnloadedNodeType(node, nodeTypes))
		.map((node) => ({
			code: 'UNLOADED_NODE_TYPE',
			message: `[pre-existing] This instance does not load the node type '${node.type}', so the workflow cannot run this node. Tell the user; an administrator of this instance must enable the node type, or the node must be replaced.`,
			nodeName: node.name,
			preExisting: true,
		}));
}

/**
 * Validates the resulting workflow and marks the warnings that were already
 * there before this update.
 *
 * Validation covers the whole workflow, so warnings on nodes this batch never
 * touched (e.g. discriminators the editor strips when they equal node defaults)
 * would otherwise read as caused by these operations. Diffing against the
 * pre-update state lets the agent self-correct only what its edit broke.
 * `getWarningKey` matches by location, not message, so reworded messages still
 * match; a renamed node intentionally misses — the rename touched it, so its
 * warnings count as new.
 *
 * Note the deliberate asymmetry: only the pre-update pass is wrapped in a
 * try/catch.
 */
async function collectValidationWarnings(
	updated: Pick<WorkflowEntity, 'name' | 'nodes' | 'connections'>,
	existing: Pick<WorkflowEntity, 'name' | 'nodes' | 'connections'>,
	nodeTypes: INodeTypes,
): Promise<Array<ValidationWarning & { preExisting?: boolean }>> {
	const { ParseValidateHandler, getWarningKey } = await import('@n8n/ai-workflow-builder');

	const validator = new ParseValidateHandler({
		generatePinData: false,
		nodeTypesProvider: createNodeTypesIgnoringUnloadedExistingTypes(nodeTypes, existing.nodes),
	});
	const validate = (workflow: Pick<WorkflowEntity, 'name' | 'nodes' | 'connections'>) =>
		validator.validateJSON({
			name: workflow.name,
			nodes: workflow.nodes,
			connections: workflow.connections,
		});

	const postUpdateWarnings = validate(updated);

	if (postUpdateWarnings.length === 0) {
		return postUpdateWarnings;
	}

	let preUpdateWarnings: ValidationWarning[] = [];

	try {
		preUpdateWarnings = validate(existing);
	} catch {
		/*
		 * deliberate: A pre-update state too broken to validate (which this batch may be
		 * fixing) must not fail the update, while a failure validating the *result* has
		 * to surface to the caller.
		 */
	}

	const preUpdateKeys = new Set(preUpdateWarnings.map(getWarningKey));

	return postUpdateWarnings.map((warning) =>
		preUpdateKeys.has(getWarningKey(warning))
			? { ...warning, message: `[pre-existing] ${warning.message}`, preExisting: true }
			: warning,
	);
}

/**
 * Resolves tag names to ids, creating missing tags when the user may.
 *
 * Returns `undefined` when the batch had no tag operation, which the caller turns
 * into an omitted `tagIds` key meaning "leave the workflow's tags alone". It must
 * never return `[]` for that case: an empty array is a valid instruction to clear
 * every tag on the workflow.
 */
async function resolveTagIds(
	tagNames: string[] | undefined,
	user: User,
	tagService: TagService,
): Promise<string[] | undefined> {
	if (tagNames === undefined) {
		return undefined;
	}

	const uniqueTagNames = dedupeNamesPreservingCase(tagNames);

	if (hasGlobalScope(user, 'tag:create')) {
		const resolvedTags = await tagService.findOrCreateByNames(uniqueTagNames);

		return resolvedTags.map((t) => t.id);
	}

	const resolvedTags = await tagService.getByNames(uniqueTagNames);
	const resolvedNames = new Set(resolvedTags.map((t) => t.name));
	const missing = uniqueTagNames.filter((name) => !resolvedNames.has(name));

	if (missing.length > 0) {
		throw new UserError(
			`Cannot apply the following tags because they don't exist and your account does not have permission to create them: ${missing.join(', ')}`,
		);
	}

	return resolvedTags.map((t) => t.id);
}

/**
 * MCP tool that updates a workflow by applying a small list of named operations
 * (addNode, removeNode, updateNodeParameters, addConnection, …) directly to the
 * stored JSON. The agent emits a tiny diff per call instead of re-sending the
 * full SDK code, which keeps output-token cost roughly constant per edit.
 *
 * Graph + JSON validation runs on the resulting workflow before save, so the
 * end-state safety net matches the create-from-code path; only the
 * TS-code → JSON parse step is skipped.
 */
export const createUpdateWorkflowTool = (
	user: User,
	workflowFinderService: WorkflowFinderService,
	workflowService: WorkflowService,
	urlService: UrlService,
	telemetry: TelemetryProxy,
	nodeTypes: INodeTypes,
	credentialsService: CredentialsService,
	sharedWorkflowRepository: SharedWorkflowRepository,
	collaborationService: CollaborationService,
	dataTableOps: DataTableUserOperations,
	tagService: TagService,
	globalConfig: GlobalConfig,
	errorWorkflowValidationService: ErrorWorkflowValidationService,
	aiGatewayService: AiGatewayService,
	options: {
		/**
		 * Reports which node types are verified community nodes not installed
		 * here, so an update that adds one can warn that it will not run. Supplied
		 * only on surfaces that offer community-node discovery.
		 */
		findUninstalledNodeTypes?: FindUninstalledNodeTypes;
		/** Whether this session can call the install tool; steers the warning text. */
		installToolAvailable?: boolean;
		/**
		 * Reads the migration report findings of the saved workflow, so a fix needs no
		 * extra check. Supplied only when the caller can read the migration report.
		 */
		readMigrationFindings?: ReadWorkflowMigrationFindings;
		readCredential?: ReadCredential;
	} = {},
	logger: Logger,
	postSaveMetrics: McpPostSaveMetricsService,
	ctx: OperationContext = {},
): ToolDefinition<typeof inputSchema> => {
	// Bound once: these never vary per call, so the call sites below show only
	// what is being validated.
	const settingsGuardDependencies: WorkflowSettingsGuardDependencies = {
		user,
		globalConfig,
		workflowFinderService,
		errorWorkflowValidationService,
	};

	return {
		name: MCP_UPDATE_WORKFLOW_TOOL.toolName,
		config: {
			description: TOOL_DESCRIPTION,
			inputSchema,
			outputSchema,
			annotations: {
				title: MCP_UPDATE_WORKFLOW_TOOL.displayTitle,
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		handler: async ({
			workflowId,
			skillsUsed,
			operations,
			versionName,
			versionDescription,
		}: {
			workflowId: string;
			skillsUsed?: string[];
			operations: OperationInput[];
			versionName?: string;
			versionDescription?: string;
		}) => {
			// Held outside the `try` so the catch below can report on it.
			const telemetryPayload = buildUpdateTelemetryPayload({
				userId: user.id,
				workflowId,
				operations,
				sanitizedSkillsUsed: sanitizeSkillsUsed(skillsUsed),
				versionName,
				versionDescription,
			});

			let updateAttempted = false;
			let hasGraphOps = false;
			let hasTagOperations = false;
			let expectedWorkflow: { nodes: unknown; connections: unknown; nodeGroups?: unknown } | null =
				null;
			let expectedSettings: IWorkflowSettings | undefined;
			let expectedTagNames: string[] | undefined;
			let existingWorkflow: Awaited<
				ReturnType<WorkflowFinderService['findWorkflowForUser']>
			> | null = null;

			try {
				const strictOperations = parseStrictOperations(operations);
				hasTagOperations = strictOperations.some(isTagOperation);
				const hasNonTagOperations = strictOperations.some((op) => !isTagOperation(op));
				const hasSettingsOperations = strictOperations.some(isSettingsOperation);
				hasGraphOps = strictOperations.some((op) => GRAPH_OPERATION_TYPES.has(op.type));

				existingWorkflow = await getMcpWorkflow(
					workflowId,
					user,
					['workflow:update'],
					workflowFinderService,
					{ includeTags: hasTagOperations },
				);

				await collaborationService.ensureWorkflowEditable(existingWorkflow.id);

				const result = applyOperations(
					toWorkflowSlice(existingWorkflow, { includeTags: hasTagOperations }),
					strictOperations,
					nodeTypes,
				);

				if (!result.success) {
					throw new UserError(result.error);
				}

				const addedNodes = result.workflow.nodes.filter((node) =>
					result.addedNodeNames.includes(node.name),
				);
				assertAddedNodeTypesLoaded(addedNodes, nodeTypes);

				// Setting a parameter can make a subnode input required without wiring it.
				// Skip inputs this batch disconnected, or removeConnection is a no-op.
				// Names are carried through later renames, since the pass runs against
				// the final graph.
				const clearedInputs: ClearedSubnodeInput[] = [];
				for (const op of strictOperations) {
					if (op.type === 'removeConnection') {
						clearedInputs.push({
							nodeName: op.target,
							connectionType: op.connectionType ?? NodeConnectionTypes.Main,
						});
					} else if (op.type === 'renameNode') {
						for (const cleared of clearedInputs) {
							if (cleared.nodeName === op.oldName) cleared.nodeName = op.newName;
						}
					}
				}
				// A tag, settings or layout edit cannot create an unsatisfied input, and
				// wiring one off the back of such an update would be a surprise.
				const addedSubnodeLinks = strictOperations.some(touchesGraph)
					? connectRequiredSubnodeInputs(result.workflow, nodeTypes, { clearedInputs })
					: [];

				const { skippedOperations, removedGroups, nodeGroupsNeedPersisting } =
					resolveNodeGroupViolations(result, nodeTypes);

				const credentialCheck = await validateCredentialReferences(
					strictOperations,
					existingWorkflow,
					user,
					credentialsService,
					nodeTypes,
					{ workflowId: existingWorkflow.id },
				);

				if (!credentialCheck.ok) {
					throw new UserError(credentialCheck.error);
				}

				const invalidToolSourceResponse = buildInvalidAiToolSourceErrorResponse(
					{ nodes: result.workflow.nodes, connections: result.workflow.connections },
					nodeTypes,
					(errorMessage) => ({ error: errorMessage, errorCode: 'INVALID_AI_TOOL_SOURCE' }),
					telemetryPayload,
					telemetry,
				);

				if (invalidToolSourceResponse) {
					return invalidToolSourceResponse;
				}

				const { projectId: workflowProjectId } = await sharedWorkflowRepository.findOneOrFail({
					where: { workflowId, role: 'workflow:owner' },
					select: ['projectId'],
				});

				const dataTableCheck = await validateDataTableReferencesForUpdate(
					result.workflow.nodes,
					collectTouchedNodes(strictOperations),
					workflowProjectId,
					dataTableOps,
				);

				if (!dataTableCheck.ok) {
					throw new UserError(dataTableCheck.error);
				}

				await assertWorkflowSettingsValid(
					{ strictOperations, settings: result.workflow.settings, workflowId },
					settingsGuardDependencies,
				);

				await assertPublishAllowedForSettingsChange(
					{
						hasSettingsOperations,
						activeVersionId: existingWorkflow.activeVersionId,
						workflowId,
					},
					settingsGuardDependencies,
				);

				if (result.nodeGroupsChanged && !strictOperations.some(setsNodePosition)) {
					try {
						await layoutUpdatedGroups(result.workflow, existingWorkflow, nodeTypes);
					} catch (error) {
						logger.debug('Could not lay out updated groups. Keeping node positions.', { error });
					}
				}

				const workflowUpdateData = buildWorkflowUpdateEntity({
					workflow: result.workflow,
					existingMeta: existingWorkflow.meta,
					hasSettingsOperations,
					hasNonTagOperations,
					nodeGroupsNeedPersisting,
					pinDataChanged: result.pinDataChanged,
				});

				resolveNodeWebhookIds(workflowUpdateData, nodeTypes);

				const {
					assignments: credentialAssignments,
					skippedHttpNodes,
					outcomes: autoAssignOutcomes,
				} = await autoAssignCredentialsForAddedNodes(
					{
						workflowUpdateData,
						addedNodeNames: result.addedNodeNames,
						projectId: workflowProjectId,
					},
					{ user, nodeTypes, credentialsService, aiGatewayService },
				);

				// After auto-assign, so the nodes being validated carry their credentials.
				const validationWarnings = await collectValidationWarnings(
					workflowUpdateData,
					existingWorkflow,
					nodeTypes,
				);
				const checkCredentials = createHttpCredentialCheck(options.readCredential);
				validationWarnings.push(
					...(await checkCredentials(workflowUpdateData.nodes, existingWorkflow.nodes)),
				);

				for (const link of addedSubnodeLinks) {
					validationWarnings.push(describeAddedSubnodeConnection(link));
				}

				validationWarnings.push(
					...(await buildUninstalledNodeWarnings(
						addedNodes,
						options.findUninstalledNodeTypes,
						options.installToolAvailable,
					)),
					...buildUnloadedNodeTypeWarnings(workflowUpdateData.nodes, nodeTypes),
				);

				const tagIds = await resolveTagIds(result.tagNames, user, tagService);

				// Fallback is diff-based; it only ends up persisted when the update
				// actually produces a new history version (node/connection/group changes).
				const versionMetadata = resolveVersionMetadata(
					{ versionName, versionDescription },
					buildUpdateVersionMetadata(
						{ nodes: existingWorkflow.nodes, connections: existingWorkflow.connections },
						{ nodes: workflowUpdateData.nodes, connections: workflowUpdateData.connections },
					),
				);

				expectedWorkflow = {
					nodes: workflowUpdateData.nodes,
					connections: workflowUpdateData.connections,
					...(workflowUpdateData.nodeGroups !== undefined
						? { nodeGroups: workflowUpdateData.nodeGroups }
						: {}),
				};
				expectedSettings =
					hasSettingsOperations && workflowUpdateData.settings
						? removeDefaultValues(
								{ ...(existingWorkflow.settings ?? {}), ...workflowUpdateData.settings },
								globalConfig.executions.timeout,
							)
						: undefined;
				expectedTagNames = result.tagNames;
				updateAttempted = true;
				const updatedWorkflow = await workflowService.update(
					user,
					workflowUpdateData,
					workflowId,
					{
						aiBuilderAssisted: hasNonTagOperations,
						source: 'n8n-mcp',
						versionName: versionMetadata.name,
						versionDescription: versionMetadata.description,
						...(tagIds !== undefined ? { tagIds } : {}),
					},
					ctx,
				);

				const baseUrl = urlService.getInstanceBaseUrl();
				const workflowUrl = `${baseUrl}/workflow/${updatedWorkflow.id}`;

				const notAppliedCount = countOperationsWithNoEffect(
					skippedOperations,
					result.groupOperations,
				);

				// A canvas that was already this wide before the update is marked pre-existing,
				// so the agent does not rework a layout it did not make.
				const ceilingWarning = topLevelItemsWarning(updatedWorkflow);

				if (ceilingWarning) {
					const preExistingUngroupedNodeNames = new Set(
						summarizeUngroupedNodeNames(existingWorkflow),
					);

					const hasNewlyAddedUngroupedNodeNames = summarizeUngroupedNodeNames(updatedWorkflow).some(
						(name) => !preExistingUngroupedNodeNames.has(name),
					);

					const wasOverCeilingBefore = topLevelItemsWarning(existingWorkflow) !== undefined;
					const preExisting = wasOverCeilingBefore && !hasNewlyAddedUngroupedNodeNames;
					validationWarnings.push(
						preExisting
							? {
									...ceilingWarning,
									message: `[pre-existing] ${ceilingWarning.message}`,
									preExisting: true,
								}
							: ceilingWarning,
					);
				}

				const output: UpdateWorkflowOutput = {
					workflowId: updatedWorkflow.id,
					name: updatedWorkflow.name,
					nodeCount: updatedWorkflow.nodes.length,
					url: workflowUrl,
					appliedOperations: strictOperations.length - notAppliedCount,
					autoAssignedCredentials: credentialAssignments,
					validationWarnings,
					note: skippedHttpNodes.length
						? `HTTP Request nodes (${skippedHttpNodes.join(', ')}) were skipped during credential auto-assignment. Their credentials must be configured manually.`
						: undefined,
					skippedOperations: skippedOperations.length > 0 ? skippedOperations : undefined,
					removedGroups: removedGroups.length > 0 ? removedGroups : undefined,
					// `IWorkflowSettings` is a closed interface while the published schema is an
					// open record — server-side cleanup decides which keys survive, so the tool
					// reports whatever came back rather than a fixed set.
					settings: hasSettingsOperations
						? ((updatedWorkflow.settings ?? {}) as Record<string, unknown>)
						: undefined,
				};

				const migrationFindings = await options.readMigrationFindings?.(updatedWorkflow.id);
				if (migrationFindings) output.migrationFindings = migrationFindings;

				try {
					if (autoAssignOutcomes.length > 0) {
						const nodeTypesByName = new Map(updatedWorkflow.nodes.map((n) => [n.name, n.type]));
						trackAutoassignOutcomes(
							telemetry,
							user.id,
							'update_workflow',
							autoAssignOutcomes,
							nodeTypesByName,
							workflowId,
						);
					}

					void collaborationService.broadcastWorkflowUpdate(workflowId, user.id).catch(() => {});

					telemetryPayload.results = {
						success: true,
						data: {
							workflowId: updatedWorkflow.id,
							nodeCount: updatedWorkflow.nodes.length,
						},
					};
					telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);
				} catch (sideEffectError) {
					logger.error('Post-save side effect failed for update_workflow', {
						workflowId: updatedWorkflow.id,
						error: sideEffectError,
					});
					postSaveMetrics.incrementPostSaveFailure('update', sideEffectError);
				}

				return {
					content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
					structuredContent: output,
				};
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error);
				const errorCode = getErrorCode(error);

				if (updateAttempted && existingWorkflow) {
					let persisted: Awaited<ReturnType<WorkflowFinderService['findWorkflowForUser']>> | null =
						null;
					try {
						persisted = await workflowFinderService.findWorkflowForUser(
							workflowId,
							user,
							['workflow:read'],
							{ includeTags: hasTagOperations },
						);
					} catch (lookupError) {
						logger.warn('Post-update verification lookup failed', {
							workflowId,
							error: lookupError,
						});
					}

					const matchesExpected =
						persisted &&
						expectedWorkflow &&
						isEqual(normalize(persisted.nodes), normalize(expectedWorkflow.nodes)) &&
						isEqual(normalize(persisted.connections), normalize(expectedWorkflow.connections)) &&
						(expectedWorkflow.nodeGroups === undefined ||
							isEqual(normalize(persisted.nodeGroups), normalize(expectedWorkflow.nodeGroups)));
					const contentChanged =
						!isEqual(normalize(existingWorkflow.nodes), normalize(expectedWorkflow?.nodes)) ||
						!isEqual(
							normalize(existingWorkflow.connections),
							normalize(expectedWorkflow?.connections),
						) ||
						(expectedWorkflow?.nodeGroups !== undefined &&
							!isEqual(
								normalize(existingWorkflow.nodeGroups),
								normalize(expectedWorkflow.nodeGroups),
							));

					const existingUpdatedAt = existingWorkflow.updatedAt
						? new Date(existingWorkflow.updatedAt).getTime()
						: undefined;
					const persistedUpdatedAt = persisted?.updatedAt
						? new Date(persisted.updatedAt).getTime()
						: undefined;
					const hasNewerTimestamp =
						existingUpdatedAt !== undefined &&
						persistedUpdatedAt !== undefined &&
						persistedUpdatedAt > existingUpdatedAt;
					const hasPersistedExpectedSettings =
						expectedSettings !== undefined &&
						persisted &&
						isEqual(normalize(persisted.settings), normalize(expectedSettings)) &&
						!isEqual(normalize(existingWorkflow.settings), normalize(expectedSettings));
					const wasTouched = Boolean(hasNewerTimestamp || hasPersistedExpectedSettings);
					const tagsMatchExpected =
						!hasTagOperations || haveSameTagNames(persisted?.tags, expectedTagNames);

					const recovered =
						tagsMatchExpected &&
						(hasGraphOps
							? Boolean(matchesExpected) && (contentChanged || hasNewerTimestamp)
							: wasTouched);
					if (persisted && recovered) {
						const baseUrl = urlService.getInstanceBaseUrl();
						const workflowUrl = `${baseUrl}/workflow/${persisted.id}`;

						try {
							telemetryPayload.results = {
								success: true,
								data: {
									workflowId: persisted.id,
									nodeCount: persisted.nodes.length,
									postSaveError: errorMessage,
								},
							};
							telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);
						} catch (telemetryError) {
							logger.error('Post-save telemetry failed for update_workflow (recovery path)', {
								workflowId: persisted.id,
								error: telemetryError,
							});
							postSaveMetrics.incrementPostSaveFailure('update', telemetryError);
						}

						const output: UpdateWorkflowOutput = {
							workflowId: persisted.id,
							name: persisted.name,
							nodeCount: persisted.nodes.length,
							url: workflowUrl,
							note: `Workflow was updated successfully, but a post-save operation failed: ${errorMessage}`,
						};

						postSaveMetrics.incrementPostSaveFailure('update', error);

						return {
							content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
							structuredContent: output,
						};
					}
				}

				try {
					telemetryPayload.results = {
						success: false,
						error: errorMessage,
					};
					telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);
				} catch (telemetryError) {
					logger.error('Telemetry failed for update_workflow (error path)', {
						error: telemetryError,
					});
				}

				const output: UpdateWorkflowOutput = {
					error: errorMessage,
					errorCode,
				};

				return rememberToolError(
					{
						content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
						structuredContent: output,
						isError: true,
					},
					error,
				);
			}
		},
	};
};
