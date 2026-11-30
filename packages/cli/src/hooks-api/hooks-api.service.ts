import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { HooksApi, HooksApiV1, HooksApiV2, InstanceTypeV1 } from '@n8n/hooks-api';
import { InstanceSettings } from 'n8n-core';
import { UnexpectedError } from '@n8n/errors';

import { N8N_VERSION } from '@/constants';
import { ExternalHooks } from '@/external-hooks';

import { PublicHttpService } from './v1/public-http.service';
import { PublicOwnershipService } from './v1/public-ownership.service';
import { PublicWorkflowHooksService } from './v1/public-workflow-hooks.service';
import { PublicWorkflowsService } from './v1/public-workflows.service';
import { ExecutionCursorFeedStorageAdapter } from './v2/execution-cursor-feed-storage.adapter';
import { PublicExecutionActionHooksService } from './v2/public-execution-action-hooks.service';
import { PublicExecutionAdmissionHooksService } from './v2/public-execution-admission-hooks.service';
import { PublicExecutionCursorFeedService } from './v2/public-execution-cursor-feed.service';
import { PublicExecutionPushHooksService } from './v2/public-execution-push-hooks.service';

const INSTANCE_TYPES_V1: readonly string[] = [
	'main',
	'webhook',
	'worker',
] satisfies InstanceTypeV1[];

const isInstanceTypeV1 = (type: string): type is InstanceTypeV1 => INSTANCE_TYPES_V1.includes(type);

/**
 * Builds the versioned in-process API and passes it to the `register` export
 * of every hook file. This is the stable alternative to the legacy hook exports.
 */
@Service()
export class HooksApiService {
	constructor(
		private readonly logger: Logger,
		private readonly externalHooks: ExternalHooks,
		private readonly instanceSettings: InstanceSettings,
		private readonly ownership: PublicOwnershipService,
		private readonly workflows: PublicWorkflowsService,
		private readonly workflowHooks: PublicWorkflowHooksService,
		private readonly http: PublicHttpService,
		private readonly admissionHooksV2: PublicExecutionAdmissionHooksService,
		private readonly pushHooksV2: PublicExecutionPushHooksService,
		private readonly actionHooksV2: PublicExecutionActionHooksService,
		private readonly cursorFeedV2: PublicExecutionCursorFeedService,
		private readonly cursorFeedStorage?: ExecutionCursorFeedStorageAdapter,
	) {}

	async register(): Promise<void> {
		if (this.cursorFeedStorage && !this.cursorFeedV2.isConfigured) {
			this.cursorFeedV2.configure(this.cursorFeedStorage.createConfig());
		}

		const { registerFunctions } = this.externalHooks;
		if (registerFunctions.length === 0) return;

		const { instanceType } = this.instanceSettings;
		if (!isInstanceTypeV1(instanceType)) {
			this.logger.warn('Hooks API is not available on this instance type', { instanceType });
			return;
		}

		const api: HooksApi = Object.freeze({
			v1: this.buildV1(instanceType),
			v2: this.buildV2(instanceType),
		});

		for (const register of registerFunctions) {
			try {
				await register(api);
			} catch (cause) {
				throw new UnexpectedError('Hook file failed to register', { cause });
			}
		}
	}

	private buildV1(instanceType: InstanceTypeV1): HooksApiV1 {
		return Object.freeze({
			version: 1,
			instance: Object.freeze({ type: instanceType, n8nVersion: N8N_VERSION }),
			ownership: this.ownership,
			workflows: this.workflows,
			http: instanceType === 'worker' ? undefined : this.http,
			hooks: Object.freeze({ workflow: this.workflowHooks }),
		});
	}

	private buildV2(instanceType: InstanceTypeV1): HooksApiV2 {
		// Expose narrow, frozen facades so extensions cannot mutate internal handler arrays or reconfigure feeds.
		const admissionFacade: HooksApiV2['hooks']['admission'] = {
			version: this.admissionHooksV2.version,
			onPreExecute: (handler) => this.admissionHooksV2.onPreExecute(handler),
		};
		const pushFacade: HooksApiV2['hooks']['push'] = {
			version: this.pushHooksV2.version,
			onBeforeNodeAfterPush: (handler) => this.pushHooksV2.onBeforeNodeAfterPush(handler),
			onBeforeStreamChunkPush: (handler) => this.pushHooksV2.onBeforeStreamChunkPush(handler),
		};
		const actionFacade: HooksApiV2['hooks']['action'] = {
			version: this.actionHooksV2.version,
			onBeforeActionDispatch: (handler) => this.actionHooksV2.onBeforeActionDispatch(handler),
		};
		const executionCursorFacade: HooksApiV2['feeds']['executionCursor'] = {
			version: this.cursorFeedV2.version,
			readBatch: async (query) => await this.cursorFeedV2.readBatch(query),
		};

		return Object.freeze({
			version: 2,
			instance: Object.freeze({ type: instanceType, n8nVersion: N8N_VERSION }),
			hooks: Object.freeze({
				admission: Object.freeze(admissionFacade),
				push: Object.freeze(pushFacade),
				action: Object.freeze(actionFacade),
			}),
			feeds: Object.freeze({
				executionCursor: Object.freeze(executionCursorFacade),
			}),
		});
	}
}
