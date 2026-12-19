import { Tool, type Workspace } from '@n8n/agents';
import {
	appAgentBindingSchema,
	appBindingKeySchema,
	appBindingSchema,
	appBlueprintResumeSchema,
	appBlueprintSchema,
	appDataTableBindingSchema,
	type AppBinding,
	type AppBuildResponse,
	type AppBlueprint,
	appWorkflowBindingSchema,
	APP_TOOL_NAME_BY_ACTION,
	buildAppBindSessionGrantKey,
	instanceAiApprovalResumeSchema,
	type AppToolAction,
} from '@n8n/api-types';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { sanitizeInputSchema } from '../../agent/sanitize-mcp-schemas';
import type { InstanceAiAppService, InstanceAiContext } from '../../types';
import { addAppTarget, readPendingAppTarget } from './app-target-binding';
import {
	appFolder,
	checkOutDraft,
	installSdk,
	packAppFolder,
	readBaseVersion,
	writeBaseVersion,
} from './app-workspace';

type ActionSchema = z.ZodObject<{ action: z.ZodType } & z.core.$ZodShape, z.core.$ZodObjectConfig>;

const MAX_LOG_CHARS = 4000;

const APP_URL_NOTE =
	'`url` is the address of the app. It works only after the user publishes the app. ' +
	'`publishedUrl` is null until then.';

const appIdSchema = z.guid().describe('ID of the app');

const labelSchema = z.string().max(255).describe('Short summary of the change set');
const appBlueprintProposalSchema = appBlueprintSchema.omit({ additionalInstructions: true });

const ACTION_SCHEMAS = {
	create: z.object({
		action: z
			.literal('create')
			.describe(
				'Propose a new n8n App: a small static Vue app that n8n builds and hosts. ' +
					'Load `app-builder` via `load_skill` before you call this tool. ' +
					'Shows the user an editable blueprint, including its planned bindings, and creates the app only after approval. ' +
					'Then call `open_app` with the returned `app.id` before you edit files. ' +
					'Build from the approved blueprint, including its additional instructions. ' +
					'If the user cancels, do not create the app.',
			),
		blueprint: appBlueprintProposalSchema.describe('The app you propose to build'),
	}),
	list: z.object({
		action: z
			.literal('list')
			.describe(`List the apps of the project with their ids and URLs. ${APP_URL_NOTE}`),
		search: z.string().max(128).optional().describe('Only apps whose name contains this text'),
	}),
	get: z.object({
		action: z.literal('get').describe(`Get the state of an app. ${APP_URL_NOTE}`),
		appId: appIdSchema,
	}),
	open: z.object({
		action: z
			.literal('open')
			.describe(
				'Put the source of an app into the sandbox workspace. Edit it there with the workspace tools. ' +
					'Load `app-builder` via `load_skill` before you change an app. ' +
					'Keeps a folder that is already open, with its uncommitted edits.',
			),
		appId: appIdSchema,
	}),
	bindings: z.object({
		action: z
			.literal('bindings')
			.describe('List the workflows, data tables and agents that an app can call'),
		appId: appIdSchema,
	}),
	bind: z.object({
		action: z
			.literal('bind')
			.describe(
				'Add or replace one binding of an app. Saves a new version of the app. ' +
					'The user approves each binding first. If the user denies it, do not try again.',
			),
		appId: appIdSchema,
		binding: z
			.union([appWorkflowBindingSchema, appDataTableBindingSchema, appAgentBindingSchema])
			.describe(
				'The binding to add. It replaces the binding with the same key. Use the ID of a workflow, data table or agent in the app project.',
			),
	}),
	unbind: z.object({
		action: z
			.literal('unbind')
			.describe('Remove one binding of an app. Saves a new version of the app.'),
		appId: appIdSchema,
		key: appBindingKeySchema.describe('Key of the binding to remove'),
	}),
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

type UngatedAction = Exclude<AppToolAction, 'create' | 'bind'>;
type UngatedInput = {
	[A in UngatedAction]: z.infer<(typeof ACTION_SCHEMAS)[A]>;
}[UngatedAction];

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
		throw new Error('The app is not open in the workspace. Open it with `open_app` first.');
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
		baseVersionId,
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
	return { ...result, baseVersionId: current.versionId };
}

async function handle(
	context: InstanceAiContext,
	workspace: Workspace,
	apps: InstanceAiAppService,
	input: UngatedInput,
) {
	switch (input.action) {
		case 'list': {
			const { data, count } = await apps.listApps({ name: input.search });
			return {
				apps: data.map(({ id, name, namespace, url, publishedUrl }) => ({
					id,
					name,
					namespace,
					url,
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

async function withApps(
	context: InstanceAiContext,
	run: (apps: InstanceAiAppService, workspace: Workspace) => Promise<unknown>,
) {
	const apps = context.appService;
	const workspace = context.workspace;
	if (!apps || !workspace) return { error: 'Apps are not available in this conversation.' };
	try {
		return await run(apps, workspace);
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

function createCreateAppTool(context: InstanceAiContext) {
	const schema = ACTION_SCHEMAS.create;
	return new Tool(APP_TOOL_NAME_BY_ACTION.create)
		.description(schema.shape.action.description ?? '')
		.input(sanitizeInputSchema(schema.omit({ action: true })))
		.suspend(
			z.object({
				requestId: z.string(),
				message: z.string(),
				severity: z.literal('info'),
				inputType: z.literal('app-blueprint'),
				appBlueprint: appBlueprintSchema,
			}),
		)
		.resume(appBlueprintResumeSchema)
		.handler(
			async (input, ctx) =>
				await withApps(context, async (apps) => {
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
						return {
							approved: true,
							blueprint,
							error: error instanceof Error ? error.message : String(error),
						};
					}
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
		.build();
}
