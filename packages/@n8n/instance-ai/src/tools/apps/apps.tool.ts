import { Tool, type Workspace } from '@n8n/agents';
import {
	appAgentBindingSchema,
	appBindingKeySchema,
	appBindingSchema,
	appBlueprintErrorsSchema,
	appBlueprintResumeSchema,
	appBlueprintSchema,
	appDataTableBindingSchema,
	type AppBinding,
	type AppBuildResponse,
	type AppBlueprint,
	appWorkflowBindingSchema,
} from '@n8n/api-types';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { sanitizeInputSchema } from '../../agent/sanitize-mcp-schemas';
import { AppNamespaceTakenError } from '../../errors/app-namespace-taken.error';
import type { InstanceAiAppService, InstanceAiContext } from '../../types';
import { APPS_TOOL_ID } from '../tool-ids';
import { addAppTarget, readPendingAppTarget } from './app-target-binding';
import {
	appFolder,
	checkOutDraft,
	installSdk,
	packAppFolder,
	readBaseVersion,
	writeBaseVersion,
} from './app-workspace';

<<<<<<< HEAD
export { APPS_TOOL_ID };
=======
type ActionSchema = z.ZodObject<{ action: z.ZodType } & z.core.$ZodShape, z.core.$ZodObjectConfig>;

const MAX_LOG_CHARS = 4000;
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))

const MAX_LOG_CHARS = 4000;

const appIdSchema = z.guid().describe('ID of the app');

const labelSchema = z.string().max(255).describe('Short summary of the change set');
const appBlueprintProposalSchema = appBlueprintSchema.omit({ additionalInstructions: true });

const inputSchema = z.discriminatedUnion('action', [
	z.object({
		action: z.literal('create'),
		blueprint: appBlueprintProposalSchema.describe('The app you propose to build'),
	}),
	z.object({
		action: z.literal('list'),
		search: z.string().max(128).optional().describe('Only apps whose name contains this text'),
	}),
	z.object({ action: z.literal('get'), appId: appIdSchema }),
	z.object({ action: z.literal('open'), appId: appIdSchema }),
	z.object({ action: z.literal('bindings'), appId: appIdSchema }),
	z.object({
		action: z.literal('bind'),
		appId: appIdSchema,
		binding: z
			.union([appWorkflowBindingSchema, appDataTableBindingSchema, appAgentBindingSchema])
			.describe(
				'The binding to add. It replaces the binding with the same key. Use the ID of a workflow, data table or agent in the app project.',
			),
	}),
	z.object({
		action: z.literal('unbind'),
		appId: appIdSchema,
		key: appBindingKeySchema.describe('Key of the binding to remove'),
	}),
<<<<<<< HEAD
	z.object({ action: z.literal('commit'), appId: appIdSchema, label: labelSchema }),
	z.object({ action: z.literal('discard'), appId: appIdSchema }),
]);
=======
	commit: z.object({
		action: z
			.literal('commit')
			.describe('Save the open app folder as one version of the app and build it'),
		appId: appIdSchema,
		label: labelSchema,
	}),
	discard: z.object({
		action: z
			.literal('discard')
			.describe('Replace the open app folder with the current draft. Drops uncommitted edits.'),
		appId: appIdSchema,
	}),
} satisfies Record<AppToolAction, ActionSchema>;
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))

type Input = z.infer<typeof inputSchema>;
type NonCreateInput = Exclude<Input, { action: 'create' }>;

function commitResult({ versionId, status, diagnostics }: AppBuildResponse) {
	return {
		versionId,
		buildStatus: status,
		...(diagnostics && {
			diagnostics: { ...diagnostics, log: diagnostics.log.slice(-MAX_LOG_CHARS) },
		}),
	};
}

type AppSummary = { id: string; name: string; projectId: string };

async function reportChangedApp(
	context: InstanceAiContext,
	appId: string,
	loadApp: () => Promise<AppSummary>,
): Promise<AppSummary | undefined> {
	try {
		const app = await loadApp();
		await addAppTarget(context, { appId: app.id, projectId: app.projectId });
		await context.onArtifactChanged?.({
			type: 'app',
			id: app.id,
			name: app.name,
			projectId: app.projectId,
		});
		return app;
	} catch (error) {
		context.logger.warn('Failed to report the changed app', {
			appId,
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}

async function open(
	context: InstanceAiContext,
	workspace: Workspace,
	apps: InstanceAiAppService,
	appId: string,
) {
	await installSdk(workspace, apps);
	const baseVersionId = await readBaseVersion(workspace, appId);
	const result =
		baseVersionId !== undefined
			? { path: appFolder(appId), baseVersionId, alreadyOpen: true }
			: { path: appFolder(appId), baseVersionId: await checkOutDraft(workspace, apps, appId) };
	await reportChangedApp(context, appId, async () => await apps.getApp(appId));
	return result;
}

async function createApp(
	context: InstanceAiContext,
	apps: InstanceAiAppService,
	blueprint: AppBlueprint,
) {
	const pending = await readPendingAppTarget(context);
	const pendingId = pending?.projectId === context.projectId ? pending?.appId : undefined;
	const existing = pendingId ? await apps.findApp(pendingId) : undefined;
	const app =
		existing ??
		(await apps.createApp({
			name: blueprint.name,
			namespace: blueprint.namespace,
			visibility: blueprint.visibility,
			id: pendingId,
		}));
	await reportChangedApp(context, app.id, async () => app);
	return existing ? { app, alreadyCreated: true } : { app };
}

async function commit(
	context: InstanceAiContext,
	workspace: Workspace,
	apps: InstanceAiAppService,
	appId: string,
	label: string,
) {
	const baseVersionId = await readBaseVersion(workspace, appId);
	if (baseVersionId === undefined) {
		throw new Error('The app is not open in the workspace. Open it with the `open` action first.');
	}
	const build = await apps.commit(
		appId,
		baseVersionId,
		await packAppFolder(workspace, appId),
		label,
	);
	await writeBaseVersion(workspace, appId, build.versionId);
	const app = await reportChangedApp(context, appId, async () => await apps.getApp(appId));
	context.trackTelemetry?.('instance_ai_app_change_committed', {
		thread_id: context.threadId,
		app_id: appId,
		version_id: build.versionId,
		build_status: build.status,
		build_stage: build.diagnostics?.stage ?? null,
	});
	return {
		app: app ? { id: app.id, name: app.name, projectId: app.projectId } : { id: appId },
		...commitResult(build),
	};
}

/**
 * Saves a changed binding list as a new version of the app. An open app folder
 * that was on the old draft moves to the new version: the source is the same,
 * so the next commit does not conflict.
 */
async function changeBindings(
	context: InstanceAiContext,
	workspace: Workspace,
	apps: InstanceAiAppService,
	appId: string,
	change: (bindings: AppBinding[]) => AppBinding[],
) {
	const current = await apps.getBindings(appId);
	// Described bindings carry names and schemas. Parsing keeps only the binding fields.
	const bindings = change(current.bindings.map((binding) => appBindingSchema.parse(binding)));
	const result = await apps.setBindings(appId, current.versionId, bindings);
	try {
		if ((await readBaseVersion(workspace, appId)) === current.versionId) {
			await writeBaseVersion(workspace, appId, result.versionId);
		}
	} catch (error) {
		context.logger.warn('Failed to move the app folder to the new bindings version', {
			appId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
	await reportChangedApp(context, appId, async () => await apps.getApp(appId));
	return result;
}

async function handle(
	context: InstanceAiContext,
	workspace: Workspace,
	apps: InstanceAiAppService,
	input: NonCreateInput,
) {
	switch (input.action) {
		case 'list': {
			const { data, count } = await apps.listApps({ name: input.search });
			return {
				apps: data.map(({ id, name, namespace, visibility, publishedUrl }) => ({
					id,
					name,
					namespace,
					visibility,
					publishedUrl,
				})),
				count,
			};
		}
		case 'get':
			return { app: await apps.getApp(input.appId) };
		case 'open':
			return await open(context, workspace, apps, input.appId);
		case 'bindings':
			return await apps.getBindings(input.appId);
		case 'bind': {
			const { binding } = input;
			return await changeBindings(context, workspace, apps, input.appId, (bindings) => [
				...bindings.filter(({ key }) => key !== binding.key),
				binding,
			]);
		}
		case 'unbind':
			return await changeBindings(context, workspace, apps, input.appId, (bindings) => {
				if (!bindings.some(({ key }) => key === input.key)) {
					throw new Error(`The app has no binding with the key "${input.key}".`);
				}
				return bindings.filter(({ key }) => key !== input.key);
			});
		case 'commit':
			return await commit(context, workspace, apps, input.appId, input.label);
		case 'discard':
			return {
				path: appFolder(input.appId),
				baseVersionId: await checkOutDraft(workspace, apps, input.appId),
			};
	}
}

export function createAppsTool(context: InstanceAiContext) {
	return new Tool(APPS_TOOL_ID)
		.description(
			'Build n8n Apps: small static Vue apps that n8n builds and hosts. ' +
				'Load `app-builder` via `load_skill` before calling this tool. ' +
				'`create` shows an editable blueprint, including its planned bindings, and creates the app only after approval. ' +
				'After an approved `create`, call `open` with the returned `app.id` before editing files. ' +
				'Use the approved blueprint, including additional instructions, while building. ' +
				'If the user cancels, do not create the app. ' +
				'`open` puts the app source into the sandbox workspace. Edit it there with the workspace tools. ' +
				'`commit` saves the folder as one version and builds it. ' +
				'`bindings` lists the workflows, data tables and agents that the app can call. ' +
				'`bind` adds or replaces one binding and `unbind` removes one. Each change saves a new version.',
		)
		.input(sanitizeInputSchema(inputSchema))
		.suspend(
			z.object({
				requestId: z.string(),
				message: z.string(),
				severity: z.literal('info'),
				inputType: z.literal('app-blueprint'),
				appBlueprint: appBlueprintSchema,
				appBlueprintErrors: appBlueprintErrorsSchema.optional(),
			}),
		)
		.resume(appBlueprintResumeSchema)
		.handler(async (input: Input, ctx) => {
			const apps = context.appService;
			const workspace = context.workspace;
			if (!apps || !workspace) return { error: 'Apps are not available in this conversation.' };

			try {
				if (input.action === 'create') {
					const resumeData = ctx.resumeData;
					if (!resumeData) {
						return await ctx.suspend({
							requestId: nanoid(),
							message: `Review the blueprint for ${input.blueprint.name}`,
							severity: 'info',
							inputType: 'app-blueprint',
							appBlueprint: input.blueprint,
						});
					}
					if (!resumeData.approved) {
						return {
							approved: false,
							blueprint: resumeData.blueprint,
						};
					}
					const blueprint = resumeData.blueprint;
					try {
						return {
							approved: true,
							blueprint,
							...(await createApp(context, apps, blueprint)),
						};
					} catch (error) {
						// The user can fix the namespace on the card, so show it again
						// with the edits they made instead of handing the error to the model.
						// A new requestId keeps the frontend from treating it as answered.
						if (error instanceof AppNamespaceTakenError) {
							return await ctx.suspend({
								requestId: nanoid(),
								message: `Review the blueprint for ${blueprint.name}`,
								severity: 'info',
								inputType: 'app-blueprint',
								appBlueprint: blueprint,
								appBlueprintErrors: { namespace: 'taken' },
							});
						}
						return {
							approved: true,
							blueprint,
							error: error instanceof Error ? error.message : String(error),
						};
					}
<<<<<<< HEAD
				}
				return await handle(context, workspace, apps, input);
			} catch (error) {
				return { error: error instanceof Error ? error.message : String(error) };
			}
		})
=======
				}),
		)
		.build();
}

/** Names the resource when it is known, otherwise falls back to its ID. */
function describeBinding(binding: AppBinding, name: string | undefined): string {
	switch (binding.kind) {
		case 'workflow':
			return `workflow "${name ?? binding.workflowId}"`;
		case 'dataTable':
			return `data table "${name ?? binding.dataTableId}" (${binding.permissions.join(', ')})`;
		case 'agent':
			return `agent "${name ?? binding.agentId}" (${binding.permissions.join(', ')})`;
	}
}

function createBindAppTool(context: InstanceAiContext) {
	const schema = ACTION_SCHEMAS.bind;
	return new Tool(APP_TOOL_NAME_BY_ACTION.bind)
		.description(schema.shape.action.description ?? '')
		.input(sanitizeInputSchema(schema.omit({ action: true })))
		.suspend(
			z.object({
				requestId: z.string(),
				message: z.string(),
				resourceName: z.string(),
				severity: z.literal('warning'),
			}),
		)
		.resume(instanceAiApprovalResumeSchema)
		.handler(
			async ({ appId, binding }, ctx) =>
				await withApps(context, async (apps, workspace) => {
					const resumeData = ctx.resumeData;
					if (resumeData && !resumeData.approved) {
						return { denied: true, reason: 'User denied the action' };
					}
					const grantKey = buildAppBindSessionGrantKey(appId, binding);
					if (!resumeData && context.sessionApprovedToolKeys?.has(grantKey) !== true) {
						const [app, resource] = await Promise.all([
							apps.getApp(appId),
							apps.describeBinding(binding),
						]);
						return await ctx.suspend({
							requestId: nanoid(),
							message: `Give the app access to ${describeBinding(binding, resource?.name)}`,
							resourceName: app.name,
							severity: 'warning',
						});
					}
					if (resumeData?.scope === 'session') {
						await context.grantSessionToolApproval?.(grantKey);
					}
					return await changeBindings(context, workspace, apps, appId, (bindings) => [
						...bindings.filter(({ key }) => key !== binding.key),
						binding,
					]);
				}),
		)
		.build();
}

/** Builds the tool for one app action. */
export function createAppTool(context: InstanceAiContext, action: AppToolAction) {
	if (action === 'create') return createCreateAppTool(context);
	if (action === 'bind') return createBindAppTool(context);
	const schema: ActionSchema = ACTION_SCHEMAS[action];
	// The input schema omits `action`, so restore it for the shared handler.
	const withAction = (input: unknown) =>
		({ ...(typeof input === 'object' && input !== null ? input : {}), action }) as UngatedInput;
	return new Tool(APP_TOOL_NAME_BY_ACTION[action])
		.description(schema.shape.action.description ?? '')
		.input(sanitizeInputSchema(schema.omit({ action: true })))
		.handler(
			async (input) =>
				await withApps(
					context,
					async (apps, workspace) => await handle(context, workspace, apps, withAction(input)),
				),
		)
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
		.build();
}
