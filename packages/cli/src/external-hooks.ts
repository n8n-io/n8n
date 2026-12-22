import type { FrontendSettings } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { isResponseError } from '@n8n/backend-services';
import type { ClientOAuth2Options } from '@n8n/client-oauth2';
import { GlobalConfig } from '@n8n/config';
import type { TagEntity, User, ICredentialsDb, CloudHooksPeople, PublicUser } from '@n8n/db';
import {
	CredentialsRepository,
	isPerson,
	WorkflowRepository,
	SettingsRepository,
	PersonRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { RegisterHooks } from '@n8n/hooks-api';
import { ErrorReporter } from 'n8n-core';
import type {
	IDataObject,
	IRun,
	IWorkflowBase,
	Workflow,
	WorkflowExecuteMode,
	WorkflowExecutionSource,
} from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import type clientOAuth1 from 'oauth-1.0a';

import type { AbstractServer } from '@/abstract-server';
import type { Config } from '@/config';
import type { OtelConfigureHookApi } from '@/modules/otel/otel-configure-hook';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';

type Repositories = {
	User: CloudHooksPeople;
	Settings: SettingsRepository;
	Credentials: CredentialsRepository;
	Workflow: WorkflowRepository;
};

/**
 * Identity of the user performing a workflow lifecycle operation.
 *
 * `email`, `firstName` and `lastName` are nullable to match the underlying user
 * columns: a user (e.g. one invited but not yet set up) may have no name or email.
 */
export type WorkflowLifecycleHookActor = {
	id: string;
	email: string | null;
	firstName: string | null;
	lastName: string | null;
	role?: string;
};

/**
 * Projects the acting user onto the identity passed to workflow lifecycle hooks.
 *
 * @param user The user performing the lifecycle operation, if any.
 * @returns The actor identity, or `undefined` when there is no acting user.
 * @remarks An acting user is almost always present in practice, but the actor is kept
 * optional to keep the hook contract future-proof across its various callers.
 */
export function toWorkflowLifecycleHookActor(user?: User): WorkflowLifecycleHookActor | undefined {
	if (!user) {
		return undefined;
	}

	// A service account has no email or name.
	const person = isPerson(user) ? user : undefined;
	return {
		id: user.id,
		email: person?.email ?? null,
		firstName: person?.firstName ?? null,
		lastName: person?.lastName ?? null,
		role: user.role?.slug,
	};
}

/**
 * The argument of `workflow.atExecutionStart`. The hook runs once for each workflow and
 * sub-workflow execution, before the first node. A throw fails the execution.
 */
export type AtExecutionStartHookContext = {
	workflowId: string;
	executionId: string;
	parentExecutionId: string | undefined;
	mode: WorkflowExecuteMode;
	getRuntimeCredential(alias: string): Promise<IDataObject[string] | undefined>;
	/** Cannot overwrite an alias that a trigger rule stores. */
	setRuntimeCredential(alias: string, value: IDataObject[string]): Promise<void>;
};

type ExternalHooksMap = {
	'n8n.ready': [server: AbstractServer, config: Config];
	'n8n.stop': never;
	'worker.ready': never;

	'activeWorkflows.initialized': never;

	'agent.preExecute': [agentId: string];

	'credentials.create': [encryptedData: ICredentialsDb];
	'credentials.update': [newCredentialData: ICredentialsDb];
	'credentials.delete': [credentialId: string];

	'frontend.settings': [frontendSettings: FrontendSettings];

	'mfa.beforeSetup': [user: User];

	'oauth1.authenticate': [
		oAuthOptions: clientOAuth1.Options,
		oauthRequestData: { oauth_callback: string },
	];
	'oauth2.authenticate': [oAuthOptions: ClientOAuth2Options];
	'oauth2.callback': [oAuthOptions: ClientOAuth2Options];
	'oauth2.dynamicClientRegistration': [registerPayload: { redirect_uris: string[] }];

	'otel.configure': [api: OtelConfigureHookApi];

	'tag.beforeCreate': [tag: TagEntity];
	'tag.afterCreate': [tag: TagEntity];
	'tag.beforeUpdate': [tag: TagEntity];
	'tag.afterUpdate': [tag: TagEntity];
	'tag.beforeDelete': [tagId: string];
	'tag.afterDelete': [tagId: string];

	'user.deleted': [user: PublicUser];
	'user.profile.beforeUpdate': [
		userId: string,
		currentEmail: string,
		payload: { email?: string; firstName?: string; lastName?: string },
	];
	'user.profile.update': [currentEmail: string, publicUser: PublicUser];
	'user.password.update': [updatedEmail: string, updatedPassword: string | null];
	'user.invited': [emails: string[]];

	'workflow.create': [
		createdWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	'workflow.afterCreate': [
		createdWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	'workflow.activate': [
		updatedWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	'workflow.deactivate': [
		/** Pre-deactivation state (`active` is still `true`), carrying the version about to be deactivated. */
		deactivatedWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	/**
	 * Runs after the publication was applied, fully or partially, so the version
	 * runs on the leader. Needs the workflow publication service, and runs on the
	 * leader main. A failure is logged and does not change the publication status.
	 * A partial publication gives the same payload as a full one: the hook does
	 * not tell which triggers failed. The workflow stays published. n8n retries
	 * failed triggers whose error can be retried, without firing the hook again.
	 * See `PublicationLifecycleHooks` for when it fires, including a retry that
	 * applies a failed publish.
	 */
	'workflow.afterActivate': [
		/** Published state: `activeVersionId`, the nodes and the connections belong to the running version. */
		activatedWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	/**
	 * Runs after the unpublish was applied and the triggers stopped. Needs the
	 * workflow publication service, and runs on the leader main. A failure is
	 * logged and does not change the publication status. The actor is absent for
	 * a system unpublish. Archiving a published workflow also fires it, unlike
	 * `workflow.deactivate`: `workflow.afterArchive` runs when the unpublish is
	 * queued, so this hook is the signal that the triggers stopped. The payload
	 * does not reliably show the archive. See
	 * `PublicationLifecycleHooks` for when it fires, including a retry that
	 * applies a failed unpublish.
	 */
	'workflow.afterDeactivate': [
		/** Unpublished state (`active` is `false`), carrying the version that was deactivated. */
		deactivatedWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	'workflow.update': [
		updatedWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	'workflow.afterUpdate': [
		updatedWorkflow: IWorkflowBase,
		workflowContext: WorkflowHookContextService,
		actor?: WorkflowLifecycleHookActor,
	];
	'workflow.delete': [workflowId: string, actor?: WorkflowLifecycleHookActor];
	'workflow.afterDelete': [workflowId: string, actor?: WorkflowLifecycleHookActor];
	'workflow.afterArchive': [workflowId: string, actor?: WorkflowLifecycleHookActor];
	'workflow.afterUnarchive': [workflowId: string, actor?: WorkflowLifecycleHookActor];

	'workflow.preExecute': [
		workflow: Workflow,
		mode: WorkflowExecuteMode,
		workflowContext: WorkflowHookContextService,
		/**
		 * Who initiated the run. Unset means a regular user-initiated run.
		 * Agent-initiated runs mimic the trigger's mode, so consumers that meter
		 * or bill executions must check this rather than `mode` alone.
		 */
		source?: WorkflowExecutionSource,
	];
	'workflow.atExecutionStart': [context: AtExecutionStartHookContext];
	'workflow.postExecute': [
		fullRunData: IRun | undefined,
		workflowData: IWorkflowBase,
		executionId: string,
		workflowContext: WorkflowHookContextService,
	];
};
type HookNames = keyof ExternalHooksMap;

// TODO: Derive this type from Hooks
interface IExternalHooksFileData {
	[Resource: string]: {
		[Operation: string]: Array<(...args: unknown[]) => Promise<void>>;
	};
}

const hasRegisterFunction = (hookFile: unknown): hookFile is { register: RegisterHooks } =>
	typeof hookFile === 'object' &&
	hookFile !== null &&
	'register' in hookFile &&
	typeof hookFile.register === 'function';

const isPlainError = (error: unknown): error is Error =>
	error instanceof Error && Object.getPrototypeOf(error) === Error.prototype;

// Matches the 400-404 response-error range handled for `user.profile.beforeUpdate` (IAM-1455).
const isClientResponseError = (error: unknown): boolean =>
	error instanceof Error &&
	isResponseError(error) &&
	error.httpStatusCode >= 400 &&
	error.httpStatusCode <= 404;

@Service()
export class ExternalHooks {
	private readonly registered: {
		[hookName in HookNames]?: Array<(...args: ExternalHooksMap[hookName]) => Promise<void>>;
	} = {};

	private readonly dbCollections: Repositories;

	/** `register` exports of hook files that use the versioned hooks API. */
	readonly registerFunctions: RegisterHooks[] = [];

	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly globalConfig: GlobalConfig,
		personRepository: PersonRepository,
		settingsRepository: SettingsRepository,
		credentialsRepository: CredentialsRepository,
		workflowRepository: WorkflowRepository,
	) {
		this.dbCollections = {
			User: personRepository.forCloudHooks(),
			Settings: settingsRepository,
			Credentials: credentialsRepository,
			Workflow: workflowRepository,
		};
	}

	async init() {
		const externalHookFiles = this.globalConfig.externalHooks.files;

		// Load all the provided hook-files
		for (let hookFilePath of externalHookFiles) {
			hookFilePath = hookFilePath.trim();
			try {
				const hookFile: unknown = require(hookFilePath);
				if (hasRegisterFunction(hookFile)) {
					this.registerFunctions.push(hookFile.register);
				}
				this.loadHooks(hookFile as IExternalHooksFileData);
			} catch (e) {
				const error = e instanceof Error ? e : new Error(`${e}`);

				throw new UnexpectedError('Problem loading external hook file', {
					extra: { errorMessage: error.message, hookFilePath },
					cause: error,
				});
			}
		}
	}

	private loadHooks(hookFileData: IExternalHooksFileData) {
		const { registered } = this;
		for (const [resource, operations] of Object.entries(hookFileData)) {
			if (resource === 'register') continue;
			for (const operation of Object.keys(operations)) {
				const hookName = `${resource}.${operation}` as HookNames;
				registered[hookName] ??= [];
				registered[hookName].push(...operations[operation]);
			}
		}
	}

	/** Adds a hook at runtime, for example from the versioned hooks API. */
	registerHook<HookName extends HookNames>(
		hookName: HookName,
		hookFunction: (...args: ExternalHooksMap[HookName]) => Promise<void>,
	) {
		const hookFunctions: Array<(...args: ExternalHooksMap[HookName]) => Promise<void>> =
			(this.registered[hookName] ??= []);
		hookFunctions.push(hookFunction);
	}

	hasHook<HookName extends HookNames>(hookName: HookName): boolean {
		return !!this.registered[hookName]?.length;
	}

	async run<HookName extends HookNames>(
		hookName: HookName,
		hookParameters?: ExternalHooksMap[HookName],
	): Promise<void> {
		const { registered, dbCollections } = this;
		const hookFunctions = registered[hookName];
		if (!hookFunctions?.length) return;

		const context = { dbCollections };

		for (const hookFunction of hookFunctions) {
			try {
				await hookFunction.apply(context, hookParameters!);
			} catch (cause) {
				this.logger.error(`There was a problem running hook "${hookName}"`);

				// Cloud `workflow.preExecute` hooks throw a plain Error for expected business-gate
				// refusals (such as trial-ended or execution-limit messages).
				// `user.profile.beforeUpdate` hooks throw 400-404 response errors for both expected
				// profile update rejections and upstream dashboard failures, so report them at
				// warning instead of fatal. Report all other hook failures as fatal.
				const isExpectedPreExecuteGate =
					(hookName === 'workflow.preExecute' || hookName === 'workflow.atExecutionStart') &&
					isPlainError(cause);
				if (!isExpectedPreExecuteGate) {
					const error = new UnexpectedError(`External hook "${hookName}" failed`, { cause });
					const isProfileUpdateClientError =
						hookName === 'user.profile.beforeUpdate' && isClientResponseError(cause);
					this.errorReporter.error(error, {
						level: isProfileUpdateClientError ? 'warning' : 'fatal',
					});
				}

				// Throw original error, so that hooks control the error returned to use
				// For example on Cloud we return upgrade message when user reaches max executions or activations
				throw cause;
			}
		}
	}
}
