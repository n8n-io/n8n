import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
	deriveChildSecurityContext,
	isExecutionSecurityContext,
	type ExecutionSecurityContext,
} from '../security-context.types';

const makeParent = (overrides: Partial<ExecutionSecurityContext> = {}): ExecutionSecurityContext =>
	Object.freeze<ExecutionSecurityContext>({
		actor: Object.freeze({ kind: 'user', id: 'user-1' }),
		authMethod: 'session',
		projectId: 'project-a',
		redactionFloor: Object.freeze({
			version: 2,
			production: true,
			manual: false,
			source: 'workflow',
		}),
		trustSource: 'cp-sts',
		...overrides,
	});

describe('ExecutionSecurityContext', () => {
	it('re-derives projectId and never weakens parent redactionFloor across sub-workflow boundaries', () => {
		const parent = makeParent({
			redactionFloor: { version: 2, production: true, manual: true, source: 'instance' },
		});

		const child = deriveChildSecurityContext(parent, {
			projectId: 'project-b',
			redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
		});

		expect(child.projectId).toBe('project-b');
		expect(child.redactionFloor).toEqual({
			version: 2,
			production: true,
			manual: true,
			source: 'inherited',
		});
		expect(Object.isFrozen(child)).toBe(true);
		expect(Object.isFrozen(child.redactionFloor)).toBe(true);
	});

	it('clamps manual redaction to also enforce production redaction', () => {
		const parent = makeParent({
			redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
		});

		const child = deriveChildSecurityContext(parent, {
			projectId: 'project-b',
			redactionFloor: { version: 2, production: false, manual: true, source: 'workflow' },
		});

		expect(child.redactionFloor.manual).toBe(true);
		expect(child.redactionFloor.production).toBe(true);
	});

	it('preserves onBehalfOf and records original actor when switching to a child agent actor', () => {
		const parent = makeParent({ actor: { kind: 'user', id: 'human-42' } });

		const firstHop = deriveChildSecurityContext(parent, {
			projectId: 'project-agent',
			actor: { kind: 'agent', id: 'agent-1' },
			redactionFloor: { version: 2, production: true, manual: false, source: 'workflow' },
		});

		expect(firstHop.actor).toEqual({ kind: 'agent', id: 'agent-1' });
		expect(firstHop.onBehalfOf).toEqual({ kind: 'user', id: 'human-42' });

		const secondHop = deriveChildSecurityContext(firstHop, {
			projectId: 'project-sub',
			actor: { kind: 'workflow', id: 'wf-9' },
			redactionFloor: { version: 2, production: true, manual: false, source: 'workflow' },
		});

		expect(secondHop.actor).toEqual({ kind: 'workflow', id: 'wf-9' });
		expect(secondHop.onBehalfOf).toEqual({ kind: 'user', id: 'human-42' });
	});

	it('validates canonical shape with isExecutionSecurityContext', () => {
		expect(isExecutionSecurityContext(makeParent())).toBe(true);
		expect(isExecutionSecurityContext(null)).toBe(false);
		expect(isExecutionSecurityContext({ actor: { kind: 'user', id: '' } })).toBe(false);
		expect(
			isExecutionSecurityContext(
				Object.freeze({
					...makeParent(),
					authMethod: '' as ExecutionSecurityContext['authMethod'],
				}),
			),
		).toBe(false);
		expect(
			isExecutionSecurityContext(
				Object.freeze({
					...makeParent(),
					redactionFloor: Object.freeze({
						version: 2,
						production: false,
						manual: true,
						source: 'workflow',
					}),
				}),
			),
		).toBe(false);
		expect(isExecutionSecurityContext({ ...makeParent() })).toBe(false);
	});

	it('blocks user impersonation when a non-user parent derives a child context', () => {
		const serviceParent = makeParent({
			actor: Object.freeze({ kind: 'service', id: 'svc-webhook' }),
			authMethod: 'system',
		});

		const child = deriveChildSecurityContext(serviceParent, {
			projectId: 'project-b',
			actor: { kind: 'user', id: 'victim-owner' },
			redactionFloor: { version: 2, production: true, manual: false, source: 'workflow' },
		});

		expect(child.actor).toEqual({ kind: 'service', id: 'svc-webhook' });
		expect(child.onBehalfOf).toBeUndefined();
	});

	it('preserves Track 4 redaction floors, blocks user issuer spoofing, and rejects whitespace projectId', () => {
		const track4Parent = Object.freeze({
			actor: Object.freeze({ kind: 'agent' as const, id: 'agent-1' }),
			authMethod: 'session' as const,
			projectId: 'proj-a',
			redactionFloor: Object.freeze({ policy: 'all', enforcedByLicense: true }),
			trustSource: 'cp-sts' as const,
		}) as unknown as ExecutionSecurityContext;

		const childFromTrack4 = deriveChildSecurityContext(track4Parent, {
			projectId: 'proj-a',
			redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
		});
		expect(childFromTrack4.redactionFloor.production).toBe(true);
		expect(childFromTrack4.redactionFloor.manual).toBe(true);

		const userParent = makeParent({
			actor: Object.freeze({ kind: 'user', id: 'user-1', issuer: 'tenant-a' }),
		});
		const derived = deriveChildSecurityContext(userParent, {
			projectId: '   ',
			actor: { kind: 'user', id: 'user-1', issuer: 'tenant-b-spoofed' },
			redactionFloor: { version: 2, production: true, manual: true, source: 'workflow' },
		});
		expect(derived.actor.issuer).toBe('tenant-a');
		expect(derived.projectId).toBe('project-a');
		expect(isExecutionSecurityContext(derived)).toBe(true);
	});

	it('keeps security-context.types.ts free of @n8n/di, TypeORM, and Express imports', () => {
		const source = readFileSync(resolve(__dirname, '../security-context.types.ts'), 'utf8');
		expect(source).not.toMatch(/\bfrom\s+['"](@n8n\/di|@n8n\/typeorm|typeorm|express)['"]/);
	});
});
