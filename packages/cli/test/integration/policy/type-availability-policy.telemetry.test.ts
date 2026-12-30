import { EventService, PostHogClient } from '@n8n/backend-services';
import { mockInstance, testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeTypes } from '@/node-types';
import { Telemetry } from '@/telemetry';

import { createAdmin, createMember, createOwner } from '../shared/db/users';

/**
 * The telemetry relay reads the role of the user who wrote a policy, to report `acting_as`. The
 * relay unit tests mock that read, so this test sends users with their stored roles through it.
 */

const telemetry = mockInstance(Telemetry);
mockInstance(License);
mockInstance(LoadNodesAndCredentials);
mockInstance(NodeTypes);
mockInstance(PostHogClient);

const scopeDeleted = (
	user: User,
	kind: string,
): RelayEventMap['node-type-policy-scope-deleted'] => ({
	updatedBy: user.id,
	kind,
	projectId: 'project-1',
	scopeId: 'scope-1',
	before: { defaultAction: 'allow', version: 1, attachments: [] },
});

beforeAll(async () => {
	await testDb.init();
	Container.get(GlobalConfig).diagnostics.enabled = true;
	await Container.get(TelemetryEventRelay).init();
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(() => {
	telemetry.track.mockClear();
});

describe('acting_as on the type availability policy events', () => {
	test.each([
		['the owner', 'node-types', 'instance_admin', createOwner],
		['a global admin', 'credential-types', 'instance_admin', createAdmin],
		['a member', 'node-types', 'project_admin', createMember],
		['a member', 'credential-types', 'project_admin', createMember],
	] as const)('reports %s who writes a %s policy as %s', async (_, kind, actingAs, create) => {
		const user = await create();

		Container.get(EventService).emit('node-type-policy-scope-deleted', scopeDeleted(user, kind));

		// The handler reads the user from the database before it tracks the event.
		await vi.waitFor(() =>
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_DELETED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({ user_id: user.id, kind, acting_as: actingAs }),
			),
		);
	});
});
