import { InMemorySimulationWorldStore } from '../simulation-world-store';
import { describeTestChatAcrossMains } from './test-chat-world-across-mains.suite';

const { mockGetBase } = vi.hoisted(() => ({ mockGetBase: vi.fn() }));
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));
vi.mock('../../json-config/agent-document', () => ({
	toAgentDocument: (schema: unknown) => schema,
}));
vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn().mockResolvedValue(true),
}));

/** TRUST-1620. The mains share the in-memory store, as the reference for other stores. */
describeTestChatAcrossMains(
	'a TypeScript AI Gym test chat across two mains',
	{
		create: () => new InMemorySimulationWorldStore(),
		createWithClock: (now) => new InMemorySimulationWorldStore(now),
	},
	mockGetBase,
);
