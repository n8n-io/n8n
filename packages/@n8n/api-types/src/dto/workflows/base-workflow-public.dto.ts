import '../../openapi-extend';

import type { IConnections } from 'n8n-workflow';
import { z } from 'zod';

import {
	connectionsOpenApi,
	readOnlyTimestampOpenApi,
	workflowCreateFieldDocs,
	workflowCreateReadOnlyFieldDocs,
	workflowNodeFieldDocs,
	workflowNodeGroupFieldDocs,
	workflowSettingsFieldDocs,
} from './workflow-public.openapi';
import { redactionRulesSchema } from './base-workflow.dto';
import { readOnlyPublicSchema } from '../../schemas/read-only-public.schema';

const customTelemetryTagPublicSchema = z
	.object({
		key: z.string(),
		value: z.string(),
	})
	.strict();

// The node schema accepts these fields and drops them, so a public update never sends them.
export const PUBLIC_API_IGNORED_NODE_FIELDS = ['extendsCredential'] as const;

const workflowNodeWritePublicSchema = z
	.object({
		id: z.string().optional().openapi(workflowNodeFieldDocs.id),
		name: z.string().optional().openapi(workflowNodeFieldDocs.name),
		webhookId: z.string().optional(),
		disabled: z.boolean().optional(),
		notesInFlow: z.boolean().optional(),
		notes: z.string().optional(),
		type: z.string().optional().openapi(workflowNodeFieldDocs.type),
		typeVersion: z.number().optional().openapi(workflowNodeFieldDocs.typeVersion),
		executeOnce: z.boolean().optional().openapi(workflowNodeFieldDocs.executeOnce),
		alwaysOutputData: z.boolean().optional().openapi(workflowNodeFieldDocs.alwaysOutputData),
		retryOnFail: z.boolean().optional().openapi(workflowNodeFieldDocs.retryOnFail),
		maxTries: z.number().optional(),
		waitBetweenTries: z.number().optional(),
		continueOnFail: z
			.boolean()
			.optional()
			.openapi({ ...workflowNodeFieldDocs.continueOnFail, deprecated: true }),
		onError: z.string().optional().openapi(workflowNodeFieldDocs.onError),
		position: z
			.array(z.number())
			.optional()
			.openapi({ example: [...workflowNodeFieldDocs.position.example] }),
		parameters: z.record(z.string(), z.unknown()).optional(),
		credentials: z
			.record(z.string(), z.unknown())
			.optional()
			.openapi(workflowNodeFieldDocs.credentials),
		customTelemetryTags: z
			.object({ tag: z.array(customTelemetryTagPublicSchema).optional() })
			.strict()
			.optional(),
		// Accepted but ignored, this is an internal editor-produced marker for credential-only HTTP Request nodes
		extendsCredential: z.string().optional(),
		createdAt: readOnlyPublicSchema(readOnlyTimestampOpenApi),
		updatedAt: readOnlyPublicSchema(readOnlyTimestampOpenApi),
	})
	.strict()
	.transform(({ extendsCredential: _extendsCredential, ...node }) => node);

const workflowNodeGroupWritePublicSchema = z
	.object({
		id: z.string().openapi(workflowNodeGroupFieldDocs.id),
		name: z.string().openapi(workflowNodeGroupFieldDocs.name),
		description: z.string().max(155).optional().openapi(workflowNodeGroupFieldDocs.description),
		nodeIds: z.array(z.string()).openapi(workflowNodeGroupFieldDocs.nodeIds),
	})
	.strict();

const workflowSettingsWritePublicSchema = z
	.object({
		saveExecutionProgress: z.boolean().optional(),
		saveManualExecutions: z.boolean().optional(),
		saveDataErrorExecution: z.enum(['all', 'none']).optional(),
		saveDataSuccessExecution: z.enum(['all', 'none']).optional(),
		executionTimeout: z.number().optional().openapi(workflowSettingsFieldDocs.executionTimeout),
		errorWorkflow: z.string().optional().openapi(workflowSettingsFieldDocs.errorWorkflow),
		timezone: z.string().optional().openapi(workflowSettingsFieldDocs.timezone),
		executionOrder: z.string().optional().openapi(workflowSettingsFieldDocs.executionOrder),
		binaryMode: z
			.enum(['separate', 'combined'])
			.optional()
			.openapi(workflowSettingsFieldDocs.binaryMode),
		// Accepted but ignored: a stored workflow can hold any value here, so a GET-then-PUT must not fail on it
		engineType: z.string().nullable().optional().openapi(workflowSettingsFieldDocs.engineType),
		callerPolicy: z
			.enum(['any', 'none', 'workflowsFromAList', 'workflowsFromSameOwner'])
			.optional()
			.openapi(workflowSettingsFieldDocs.callerPolicy),
		callerIds: z.string().optional().openapi(workflowSettingsFieldDocs.callerIds),
		timeSavedMode: z
			.enum(['fixed', 'dynamic'])
			.optional()
			.openapi(workflowSettingsFieldDocs.timeSavedMode),
		timeSavedPerExecution: z
			.number()
			.optional()
			.openapi(workflowSettingsFieldDocs.timeSavedPerExecution),
		redactionPolicy: z
			.enum(['none', 'non-manual', 'manual-only', 'all'])
			.optional()
			.openapi(workflowSettingsFieldDocs.redactionPolicy),
		redactCallerExecutions: z
			.boolean()
			.optional()
			.openapi(workflowSettingsFieldDocs.redactCallerExecutions),
		// A stored workflow can hold these, so a GET-then-PUT must not fail on them or drop them
		redactionRules: redactionRulesSchema
			.optional()
			.openapi(workflowSettingsFieldDocs.redactionRules),
		redactionRulesManual: z
			.boolean()
			.optional()
			.openapi(workflowSettingsFieldDocs.redactionRulesManual),
		availableInMCP: z.boolean().optional().openapi(workflowSettingsFieldDocs.availableInMCP),
		customTelemetryTags: z.array(customTelemetryTagPublicSchema).optional(),
		credentialResolverId: z
			.string()
			.optional()
			.openapi(workflowSettingsFieldDocs.credentialResolverId),
	})
	.strict()
	.transform(
		({
			binaryMode: _binaryMode,
			engineType: _engineType,
			credentialResolverId: _resolverId,
			...settings
		}) => settings,
	);

const sharedWorkflowWritePublicSchema = z
	.object({
		role: z.string().optional().openapi({ example: 'workflow:owner' }),
		workflowId: z.string().optional().openapi({ example: '2tUt1wbLX592XDdX' }),
		projectId: z.string().optional().openapi({ example: '2tUt1wbLX592XDdX' }),
		project: z
			.object({
				id: readOnlyPublicSchema({ type: 'string', readOnly: true }),
				name: z.string().optional(),
				type: readOnlyPublicSchema({ type: 'string', readOnly: true }),
			})
			.loose()
			.optional(),
		createdAt: readOnlyPublicSchema(readOnlyTimestampOpenApi),
		updatedAt: readOnlyPublicSchema(readOnlyTimestampOpenApi),
	})
	.strict();

const staticDataWritePublicSchema = z
	.union([
		z
			.string()
			.refine(
				(value) => {
					try {
						JSON.parse(value);
						return true;
					} catch {
						return false;
					}
				},
				{ message: 'must be a JSON string' },
			)
			.openapi({ format: 'jsonString' }),
		z.record(z.string(), z.unknown()),
	])
	// `.nullable()`, not a `z.null()` member: that would add a second `{ nullable: true }` branch.
	.nullable()
	.openapi(workflowCreateFieldDocs.staticData);

// Each route adds `description` to its own DTO so their request schemas stay independent.
export const workflowWritePublicShape = {
	id: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.id),
	name: z.string().openapi(workflowCreateFieldDocs.name),
	active: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.active),
	activeVersionId: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.activeVersionId),
	createdAt: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.createdAt),
	updatedAt: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.updatedAt),
	isArchived: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.isArchived),
	versionId: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.versionId),
	triggerCount: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.triggerCount),
	nodes: z.array(workflowNodeWritePublicSchema).openapi(workflowCreateFieldDocs.nodes),
	connections: z
		.custom<IConnections>(
			(value) => typeof value === 'object' && value !== null && !Array.isArray(value),
			{ message: 'must be object' },
		)
		.openapi(connectionsOpenApi),
	settings: workflowSettingsWritePublicSchema,
	nodeGroups: z
		.array(workflowNodeGroupWritePublicSchema)
		.optional()
		.openapi(workflowCreateFieldDocs.nodeGroups),
	staticData: staticDataWritePublicSchema.optional(),
	pinData: z
		.record(z.string(), z.unknown())
		.nullable()
		.optional()
		.openapi(workflowCreateFieldDocs.pinData),
	projectId: z.string().optional().openapi(workflowCreateFieldDocs.projectId),
	parentFolderId: z.string().nullable().optional().openapi(workflowCreateFieldDocs.parentFolderId),
	meta: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.meta),
	tags: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.tags),
	shared: z
		.array(sharedWorkflowWritePublicSchema)
		.optional()
		.openapi(workflowCreateFieldDocs.shared),
	activeVersion: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.activeVersion),
} as const;
