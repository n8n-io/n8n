import type { InstanceTypeV1 } from '../v1/hooks-api';
import type { ExecutionActionHooksV2 } from './action-hooks';
import type { ExecutionAdmissionHooksV2 } from './admission-hooks';
import type { ExecutionCursorFeedV2 } from './cursor-feed';
import type { ExecutionPushHooksV2 } from './push-hooks';

export interface HooksApiV2 {
	readonly version: 2;
	readonly instance: {
		readonly type: InstanceTypeV1;
		readonly n8nVersion: string;
	};
	readonly hooks: {
		readonly admission: ExecutionAdmissionHooksV2;
		readonly push: ExecutionPushHooksV2;
		readonly action: ExecutionActionHooksV2;
	};
	readonly feeds: {
		readonly executionCursor: ExecutionCursorFeedV2;
	};
}
