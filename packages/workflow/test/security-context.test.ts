import { describe, expect, it } from 'vitest';

import {
	deriveChildSecurityContext,
	isExecutionSecurityContext,
	type ExecutionSecurityContext,
} from '../src/security-context';

describe('n8n-workflow security-context', () => {
	it('enforces projectId re-derivation and monotonic redactionFloor', () => {
		const parent: ExecutionSecurityContext = {
			actor: { kind: 'user', id: 'u-1' },
			authMethod: 'oauth2',
			projectId: 'proj-parent',
			redactionFloor: { version: 2, production: true, manual: false, source: 'instance' },
			trustSource: 'cp-sts',
		};

		const child = deriveChildSecurityContext(parent, {
			projectId: 'proj-child',
			redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
		});

		expect(child.projectId).toBe('proj-child');
		expect(child.redactionFloor.production).toBe(true);
		expect(child.redactionFloor.source).toBe('inherited');
		expect(isExecutionSecurityContext(child)).toBe(true);
	});
});
