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
import { readOnlyPublicSchema } from '../../schemas/read-only-public.schema';
import { customFieldValuesInputPublicSchema } from '../custom-fields/custom-field-public.dto';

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
		id: z.string().optional().meta(workflowNodeFieldDocs.id),
		name: z.string().optional().meta(workflowNodeFieldDocs.name),
		webhookId: z.string().optional(),
		disabled: z.boolean().optional(),
		notesInFlow: z.boolean().optional(),
		notes: z.string().optional(),
		type: z.string().optional().meta(workflowNodeFieldDocs.type),
		typeVersion: z.number().optional().meta(workflowNodeFieldDocs.typeVersion),
		executeOnce: z.boolean().optional().meta(workflowNodeFieldDocs.executeOnce),
		alwaysOutputData: z.boolean().optional().meta(workflowNodeFieldDocs.alwaysOutputData),
		retryOnFail: z.boolean().optional().meta(workflowNodeFieldDocs.retryOnFail),
		maxTries: z.number().optional(),
		waitBetweenTries: z.number().optional(),
		continueOnFail: z
			.boolean()
			.optional()
			.meta({ ...workflowNodeFieldDocs.continueOnFail, deprecated: true }),
		onError: z.string().optional().meta(workflowNodeFieldDocs.onError),
		position: z
			.array(z.number())
			.optional()
			.meta({ example: [...workflowNodeFieldDocs.position.example] }),
		parameters: z.record(z.string(), z.unknown()).optional(),
		credentials: z
			.record(z.string(), z.unknown())
			.optional()
			.meta(workflowNodeFieldDocs.credentials),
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
		id: z.string().meta(workflowNodeGroupFieldDocs.id),
		name: z.string().meta(workflowNodeGroupFieldDocs.name),
		description: z.string().max(155).optional().meta(workflowNodeGroupFieldDocs.description),
		nodeIds: z.array(z.string()).meta(workflowNodeGroupFieldDocs.nodeIds),
	})
	.strict();

const workflowSettingsWritePublicSchema = z
	.object({
		saveExecutionProgress: z.boolean().optional(),
		saveManualExecutions: z.boolean().optional(),
		saveDataErrorExecution: z.enum(['all', 'none']).optional(),
		saveDataSuccessExecution: z.enum(['all', 'none']).optional(),
		executionTimeout: z.number().optional().meta(workflowSettingsFieldDocs.executionTimeout),
		errorWorkflow: z.string().optional().meta(workflowSettingsFieldDocs.errorWorkflow),
		timezone: z.string().optional().meta(workflowSettingsFieldDocs.timezone),
		executionOrder: z.string().optional().meta(workflowSettingsFieldDocs.executionOrder),
		binaryMode: z
			.enum(['separate', 'combined'])
			.optional()
			.meta(workflowSettingsFieldDocs.binaryMode),
		// Accepted but ignored: a stored workflow can hold any value here, so a GET-then-PUT must not fail on it
		engineType: z.string().nullable().optional().meta(workflowSettingsFieldDocs.engineType),
		callerPolicy: z
			.enum(['any', 'none', 'workflowsFromAList', 'workflowsFromSameOwner'])
			.optional()
			.meta(workflowSettingsFieldDocs.callerPolicy),
		callerIds: z.string().optional().meta(workflowSettingsFieldDocs.callerIds),
		timeSavedMode: z
			.enum(['fixed', 'dynamic'])
			.optional()
			.meta(workflowSettingsFieldDocs.timeSavedMode),
		timeSavedPerExecution: z
			.number()
			.optional()
			.meta(workflowSettingsFieldDocs.timeSavedPerExecution),
		redactionPolicy: z
			.enum(['none', 'non-manual', 'manual-only', 'all'])
			.optional()
			.meta(workflowSettingsFieldDocs.redactionPolicy),
		redactCallerExecutions: z
			.boolean()
			.optional()
			.meta(workflowSettingsFieldDocs.redactCallerExecutions),
		availableInMCP: z.boolean().optional().meta(workflowSettingsFieldDocs.availableInMCP),
		customTelemetryTags: z.array(customTelemetryTagPublicSchema).optional(),
		credentialResolverId: z
			.string()
			.optional()
			.meta(workflowSettingsFieldDocs.credentialResolverId),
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
		role: z.string().optional().meta({ example: 'workflow:owner' }),
		workflowId: z.string().optional().meta({ example: '2tUt1wbLX592XDdX' }),
		projectId: z.string().optional().meta({ example: '2tUt1wbLX592XDdX' }),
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
			.meta({ format: 'jsonString' }),
		z.record(z.string(), z.unknown()),
	])
	// `.nullable()`, not a `z.null()` member: that would add a second `{ nullable: true }` branch.
	.nullable()
	.meta(workflowCreateFieldDocs.staticData);

// Each route adds `description` to its own DTO so their request schemas stay independent.
export const workflowWritePublicShape = {
	id: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.id),
	name: z.string().meta(workflowCreateFieldDocs.name),
	active: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.active),
	activeVersionId: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.activeVersionId),
	createdAt: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.createdAt),
	updatedAt: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.updatedAt),
	isArchived: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.isArchived),
	versionId: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.versionId),
	triggerCount: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.triggerCount),
	nodes: z.array(workflowNodeWritePublicSchema).meta(workflowCreateFieldDocs.nodes),
	connections: z
		.custom<IConnections>(
			(value) => typeof value === 'object' && value !== null && !Array.isArray(value),
			{ message: 'must be object' },
		)
		.meta(connectionsOpenApi),
	settings: workflowSettingsWritePublicSchema,
	nodeGroups: z
		.array(workflowNodeGroupWritePublicSchema)
		.optional()
		.meta(workflowCreateFieldDocs.nodeGroups),
	staticData: staticDataWritePublicSchema.optional(),
	pinData: z
		.record(z.string(), z.unknown())
		.nullable()
		.optional()
		.meta(workflowCreateFieldDocs.pinData),
	projectId: z.string().optional().meta(workflowCreateFieldDocs.projectId),
	parentFolderId: z.string().nullable().optional().meta(workflowCreateFieldDocs.parentFolderId),
	meta: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.meta),
	tags: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.tags),
	shared: z.array(sharedWorkflowWritePublicSchema).optional().meta(workflowCreateFieldDocs.shared),
	activeVersion: readOnlyPublicSchema(workflowCreateReadOnlyFieldDocs.activeVersion),
	customFields: customFieldValuesInputPublicSchema.optional(),
} as const;
