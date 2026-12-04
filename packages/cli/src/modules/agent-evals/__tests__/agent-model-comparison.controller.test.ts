import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { mock, type MockProxy } from 'vitest-mock-extended';

import type { AgentEvalsFlagGate } from '../agent-evals-flag-gate';
import { AgentModelComparisonController } from '../agent-model-comparison.controller';
import type { GoldCaseService } from '../gold-case/gold-case.service';

vi.mock('../agent-evals-flag-gate', () => ({ AgentEvalsFlagGate: class AgentEvalsFlagGate {} }));
vi.mock('../gold-case/gold-case.service', () => ({ GoldCaseService: class GoldCaseService {} }));

describe('AgentModelComparisonController', () => {
	const user = mock<User>({ id: 'user-1' });
	let goldCases: MockProxy<GoldCaseService>;
	let flagGate: MockProxy<AgentEvalsFlagGate>;
	let controller: AgentModelComparisonController;

	function makeReq<P extends Record<string, unknown>>(params: P): AuthenticatedRequest<P> {
		return { user, params, body: {} } as unknown as AuthenticatedRequest<P>;
	}

	beforeEach(() => {
		goldCases = mock<GoldCaseService>();
		flagGate = mock<AgentEvalsFlagGate>();
		flagGate.assertEnabled.mockResolvedValue(undefined);
		controller = new AgentModelComparisonController(goldCases, flagGate);
	});

	describe('route access scopes', () => {
		const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
			AgentModelComparisonController as never,
		);
		const expectedScopes = {
			setGoldCaseState: 'agent:update',
			listGoldCases: 'agent:read',
		} as const;

		it.each(Object.entries(expectedScopes))('%s uses %s', (handlerName, scope) => {
			const access = metadata.routes.get(handlerName)?.accessScope;
			expect(access?.scope).toBe(scope);
			expect(access?.globalOnly).toBe(false);
		});

		it('pins an expected scope for every registered handler', () => {
			expect(Array.from(metadata.routes.keys()).sort()).toEqual(Object.keys(expectedScopes).sort());
		});
	});

	describe('setGoldCaseState', () => {
		it('passes the session and the state to the service', async () => {
			goldCases.setState.mockResolvedValue({ state: 'gold' });

			const result = await controller.setGoldCaseState(
				makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
				undefined,
				{ state: 'gold' },
			);

			expect(result).toEqual({ state: 'gold' });
			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(goldCases.setState).toHaveBeenCalledWith(user, 'p-1', 'a-1', 't-1', 'gold');
		});

		it('does not reach the service when the flag is off', async () => {
			flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));

			await expect(
				controller.setGoldCaseState(
					makeReq({ projectId: 'p-1', agentId: 'a-1', threadId: 't-1' }),
					undefined,
					{ state: 'gold' },
				),
			).rejects.toThrow(NotFoundError);
			expect(goldCases.setState).not.toHaveBeenCalled();
		});
	});

	describe('listGoldCases', () => {
		it('lists the gold cases of the agent', async () => {
			goldCases.list.mockResolvedValue([]);

			expect(await controller.listGoldCases(makeReq({ projectId: 'p-1', agentId: 'a-1' }))).toEqual(
				[],
			);
			expect(flagGate.assertEnabled).toHaveBeenCalledWith(user);
			expect(goldCases.list).toHaveBeenCalledWith('a-1');
		});

		it('does not reach the service when the flag is off', async () => {
			flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));

			await expect(
				controller.listGoldCases(makeReq({ projectId: 'p-1', agentId: 'a-1' })),
			).rejects.toThrow(NotFoundError);
			expect(goldCases.list).not.toHaveBeenCalled();
		});
	});
});
