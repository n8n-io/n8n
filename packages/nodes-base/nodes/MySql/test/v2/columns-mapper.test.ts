import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import mysql2 from 'mysql2/promise';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { mock } from 'vitest-mock-extended';

const mockConnection = mock<PoolConnection>();
const mockPool = mock<Pool>();

// The harness loads the node from dist via require(), so vi.mock cannot intercept its
// `mysql2/promise` import. mysql2 is externalized, so the test and the node share the same
// module instance — spy on it instead. Re-applied per test since restoreMocks resets spies.
beforeEach(() => {
	vi.spyOn(mysql2, 'createPool').mockReturnValue(mockPool);
	mockPool.getConnection.mockResolvedValue(mockConnection);
	mockPool.query.mockResolvedValue([{ affectedRows: 1 }, []] as never);
	mockPool.end.mockResolvedValue(undefined);
	mockConnection.format.mockImplementation((query: string, values?: unknown) =>
		mysql2.format(query, values as never[]),
	);
});

afterEach(() => vi.clearAllMocks());

// These runs go through the mapper value validation of the engine. Values reach MySQL
// unchanged, so MySQL converts or rejects them as in version 2.6.
describe('Test MySqlV2, update with the Columns resource mapper', () => {
	new NodeTestHarness().setupTests({
		workflowFiles: ['columns-update.workflow.json'],
		customAssertions() {
			expect(mockPool.query).toHaveBeenCalledTimes(1);
			expect(mockPool.query).toHaveBeenCalledWith(
				"UPDATE `orders` SET `qty` = '', `status` = 'DONE', `code` = '0x10' WHERE `id` = 2",
			);
		},
	});
});

describe('Test MySqlV2, upsert with the Columns resource mapper', () => {
	new NodeTestHarness().setupTests({
		workflowFiles: ['columns-upsert.workflow.json'],
		customAssertions() {
			expect(mockPool.query).toHaveBeenCalledTimes(1);
			expect(mockPool.query).toHaveBeenCalledWith(
				"INSERT INTO `orders`(`id`, `name`) VALUES('','Ann') ON DUPLICATE KEY UPDATE `name` = 'Ann'",
			);
		},
	});
});
