import { describe, expect, it } from 'vitest';

import {
	deriveChildSecurityContext,
	isExecutionSecurityContext,
	normalizeRedactionFloor,
	requiresRedactionForMode,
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

	it('preserves Track 4 PolicyIdRedactionPolicyRef and { policy: all } floors, blocks issuer spoofing, and rejects whitespace projectId', () => {
		const track4Parent = Object.freeze({
			actor: Object.freeze({ kind: 'agent' as const, id: 'agent-1' }),
			authMethod: 'session' as const,
			projectId: 'proj-a',
			redactionFloor: Object.freeze({ policyId: 'pci-strict-all', version: '1' }),
			trustSource: 'cp-sts' as const,
		}) as unknown as ExecutionSecurityContext;

		const childFromTrack4 = deriveChildSecurityContext(track4Parent, {
			projectId: 'proj-a',
			redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
		});
		expect(childFromTrack4.redactionFloor.production).toBe(true);
		expect(childFromTrack4.redactionFloor.manual).toBe(true);

		const userParent = Object.freeze<ExecutionSecurityContext>({
			actor: Object.freeze({ kind: 'user', id: 'user-1', issuer: 'tenant-a' }),
			authMethod: 'session',
			projectId: 'proj-a',
			redactionFloor: Object.freeze({
				version: 2,
				production: true,
				manual: true,
				source: 'instance',
			}),
			trustSource: 'local',
		});

		const derived = deriveChildSecurityContext(userParent, {
			projectId: '   ',
			actor: { kind: 'user', id: 'user-1', issuer: 'tenant-b-spoofed' },
			redactionFloor: { version: 2, production: true, manual: true, source: 'workflow' },
		});
		expect(derived.actor.issuer).toBe('tenant-a');
		expect(derived.projectId).toBe('proj-a');
		expect(isExecutionSecurityContext(derived)).toBe(true);
	});

	it('normalizes all redactionFloor shapes consistently and fails closed on unknown shapes', () => {
		expect(
			normalizeRedactionFloor({ version: 2, production: true, manual: false, source: 'workflow' }),
		).toEqual({ production: true, manual: false });
		expect(normalizeRedactionFloor({ policy: 'non-manual', enforcedByLicense: false })).toEqual({
			production: true,
			manual: false,
		});
		expect(normalizeRedactionFloor({ policy: 'all', enforcedByLicense: false })).toEqual({
			production: true,
			manual: true,
		});
		expect(normalizeRedactionFloor({ policy: 'none', enforcedByLicense: true })).toEqual({
			production: true,
			manual: true,
		});
		expect(normalizeRedactionFloor({ policyId: 'enterprise-pii-v1', version: '1.0.0' })).toEqual({
			production: true,
			manual: true,
		});
		expect(normalizeRedactionFloor(undefined)).toEqual({ production: true, manual: true });

		expect(
			requiresRedactionForMode(
				{ redactionFloor: { policy: 'non-manual', enforcedByLicense: false } },
				'manual',
			),
		).toBe(false);
		expect(
			requiresRedactionForMode(
				{ redactionFloor: { policy: 'non-manual', enforcedByLicense: false } },
				'webhook',
			),
		).toBe(true);
		expect(requiresRedactionForMode(undefined, 'manual')).toBe(true);
	});
});
