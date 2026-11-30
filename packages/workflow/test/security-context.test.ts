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
		expect(isExecutionSecurityContext(parent)).toBe(false);
	});

	it('rejects invalid authMethod, broken manual=>production floor, and user impersonation', () => {
		const serviceParent = Object.freeze<ExecutionSecurityContext>({
			actor: Object.freeze({ kind: 'service', id: 'svc-1' }),
			authMethod: 'system',
			projectId: 'proj-parent',
			redactionFloor: Object.freeze({
				version: 2,
				production: true,
				manual: false,
				source: 'instance',
			}),
			trustSource: 'local',
		});

		const child = deriveChildSecurityContext(serviceParent, {
			projectId: 'proj-child',
			actor: { kind: 'user', id: 'victim' },
			redactionFloor: { version: 2, production: true, manual: false, source: 'workflow' },
		});

		expect(child.actor).toEqual({ kind: 'service', id: 'svc-1' });
		expect(child.onBehalfOf).toBeUndefined();
		expect(
			isExecutionSecurityContext(
				Object.freeze({
					...serviceParent,
					authMethod: '' as ExecutionSecurityContext['authMethod'],
				}),
			),
		).toBe(false);
		expect(
			isExecutionSecurityContext(
				Object.freeze({
					...serviceParent,
					redactionFloor: Object.freeze({
						version: 2,
						production: false,
						manual: true,
						source: 'workflow',
					}),
				}),
			),
		).toBe(false);
	});
});
