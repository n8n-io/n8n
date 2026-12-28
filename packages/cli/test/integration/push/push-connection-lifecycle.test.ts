import { createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { Logger } from '@n8n/backend-common';
import { EventService, type Publisher } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { PersonRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import assert from 'node:assert';
import { mock } from 'vitest-mock-extended';
import { WebSocket } from 'ws';

import { AuthService } from '@/auth/auth.service';
import { AUTH_COOKIE_NAME } from '@/constants';
import { Push } from '@/push';
import { MfaService } from '@/mfa/mfa.service';
import { PushConfig } from '@/push/push.config';

vi.unmock('@/push');

const BROWSER_ID = 'test-browser-id';

describe('Push connection lifecycle', () => {
	const testServer = utils.setupTestServer({ endpointGroups: ['auth'], reuseServer: true });
	const clients: WebSocket[] = [];
	let owner: User;
	let push: Push;

	const issueToken = async (user: User, browserId: string) => {
		const person = await Container.get(PersonRepository).findByIdWithRole(user.id);
		return Container.get(AuthService).issueJWT(person!, false, browserId);
	};

	const open = (pushRef: string, token: string) => {
		const address = testServer.httpServer.address();
		assert(address !== null && typeof address === 'object');
		const client = new WebSocket(`ws://127.0.0.1:${address.port}/rest/push?pushRef=${pushRef}`, {
			headers: { cookie: `${AUTH_COOKIE_NAME}=${token}` },
		});
		clients.push(client);
		return client;
	};

	const connect = async (pushRef: string, token: string) => {
		const client = open(pushRef, token);
		await vi.waitFor(() => expect(push.hasPushRef(pushRef)).toBe(true));
		return client;
	};

	const runAsMultiMain = () =>
		vi.spyOn(Container.get(InstanceSettings), 'isMultiMain', 'get').mockReturnValue(true);

	beforeAll(() => {
		push = new Push(
			Container.get(PushConfig),
			Container.get(InstanceSettings),
			Container.get(Logger),
			Container.get(AuthService),
			mock<Publisher>(),
			Container.get(EventService),
		);
		push.setupPushHandler('rest', testServer.app);
		push.setupPushServer('rest', testServer.httpServer, testServer.app);
	});

	beforeEach(async () => {
		await testDb.truncate(['User']);
		owner = await createOwner();
	});

	afterEach(() => {
		for (const client of clients.splice(0)) client.terminate();
	});

	it('closes the connections of the user in all browsers when the user logs out', async () => {
		const member = await createMember();
		const tab = await connect('tab', await issueToken(owner, BROWSER_ID));
		const otherBrowser = await connect(
			'other-browser',
			await issueToken(owner, 'other-browser-id'),
		);
		const otherUser = await connect('other-user', await issueToken(member, BROWSER_ID));

		await testServer.authAgentFor(owner).post('/logout').expect(200);

		await vi.waitFor(() => {
			expect(tab.readyState).toBe(WebSocket.CLOSED);
			expect(otherBrowser.readyState).toBe(WebSocket.CLOSED);
		});
		expect(push.hasPushRef('tab')).toBe(false);
		expect(push.hasPushRef('other-browser')).toBe(false);
		expect(otherUser.readyState).toBe(WebSocket.OPEN);
		expect(push.hasPushRef('other-user')).toBe(true);
	});

	it('lets a browser that is still logged in connect again after a logout in another browser', async () => {
		const token = await issueToken(owner, 'other-browser-id');
		const closedClient = await connect('other-browser', token);
		await testServer.authAgentFor(owner).post('/logout').expect(200);
		await vi.waitFor(() => expect(closedClient.readyState).toBe(WebSocket.CLOSED));

		const newClient = await connect('other-browser', token);

		expect(newClient.readyState).toBe(WebSocket.OPEN);
	});

	it('closes only the connections of ended sessions when the pubsub subscription is back', async () => {
		runAsMultiMain();
		const token = await issueToken(owner, BROWSER_ID);
		const tab = await connect('tab', token);
		const otherBrowser = await connect(
			'other-browser',
			await issueToken(owner, 'other-browser-id'),
		);
		await Container.get(AuthService).invalidateToken(
			mock<AuthenticatedRequest>({ cookies: { [AUTH_COOKIE_NAME]: token } }),
		);
		expect(tab.readyState).toBe(WebSocket.OPEN);

		await push.closeConnectionsOfSessionsEndedWhileDisconnected();

		await vi.waitFor(() => expect(tab.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('tab')).toBe(false);
		expect(otherBrowser.readyState).toBe(WebSocket.OPEN);
		expect(push.hasPushRef('other-browser')).toBe(true);
	});

	it('keeps the open connections when the session check fails after the pubsub subscription is back', async () => {
		runAsMultiMain();
		const tab = await connect('tab', await issueToken(owner, BROWSER_ID));
		const hasSessionEnded = vi
			.spyOn(Container.get(AuthService), 'hasSessionEnded')
			.mockRejectedValueOnce(new Error('Database is not available'));

		await push.closeConnectionsOfSessionsEndedWhileDisconnected();

		expect(hasSessionEnded).toHaveBeenCalledTimes(1);
		expect(push.hasPushRef('tab')).toBe(true);
		expect(tab.readyState).toBe(WebSocket.OPEN);
	});

	it('closes a new connection when the check for an ended session fails', async () => {
		vi.spyOn(Container.get(AuthService), 'hasSessionEnded').mockRejectedValueOnce(
			new Error('Database is not available'),
		);

		const client = open('failed-check', await issueToken(owner, BROWSER_ID));

		await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('failed-check')).toBe(false);
	});

	it('closes a new connection when the user logs out during the connection setup', async () => {
		let continueSetup!: () => void;
		const setupPaused = new Promise<void>((resolve) => (continueSetup = resolve));
		const isMFAEnforced = vi
			.spyOn(Container.get(MfaService), 'isMFAEnforced')
			.mockImplementationOnce(async () => {
				await setupPaused;
				return false;
			});
		const token = await issueToken(owner, BROWSER_ID);
		const client = open('early-end', token);
		await vi.waitFor(() => expect(isMFAEnforced).toHaveBeenCalledTimes(1));

		await testServer.authlessAgent
			.post('/logout')
			.set('Cookie', `${AUTH_COOKIE_NAME}=${token}`)
			.expect(200);
		expect(client.readyState).toBe(WebSocket.OPEN);
		continueSetup();

		await vi.waitFor(() => expect(client.readyState).toBe(WebSocket.CLOSED));
		expect(push.hasPushRef('early-end')).toBe(false);
	});
});
