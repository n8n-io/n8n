import { GymAdmin } from '../gym-admin';
import { SharedTenantAdmin } from '../shared-tenants';

describe('SharedTenantAdmin', () => {
	afterEach(() => vi.restoreAllMocks());

	function setup() {
		vi.spyOn(GymAdmin.prototype, 'tenantExists').mockResolvedValue(true);
		const create = vi.spyOn(GymAdmin.prototype, 'createTenant').mockResolvedValue();
		const remove = vi.spyOn(GymAdmin.prototype, 'deleteTenant').mockResolvedValue();
		return { admin: new SharedTenantAdmin('http://gym'), create, remove };
	}

	it('makes a tenant once for the vendors of a chat', async () => {
		const { admin, create } = setup();

		await Promise.all([admin.createTenant('guard-a'), admin.createTenant('guard-a')]);
		await admin.createTenant('guard-a');

		expect(create).toHaveBeenCalledTimes(1);
	});

	it('makes a tenant for each chat', async () => {
		const { admin, create } = setup();

		await admin.createTenant('guard-a');
		await admin.createTenant('guard-b');

		expect(create).toHaveBeenCalledTimes(2);
	});

	it('deletes the tenant only with the last vendor', async () => {
		const { admin, remove } = setup();
		await admin.createTenant('guard-a');
		await admin.createTenant('guard-a');

		await admin.deleteTenant('guard-a');
		expect(remove).not.toHaveBeenCalled();

		await admin.deleteTenant('guard-a');
		expect(remove).toHaveBeenCalledTimes(1);
	});

	it('makes the tenant again after the delete', async () => {
		const { admin, create } = setup();
		await admin.createTenant('guard-a');
		await admin.deleteTenant('guard-a');

		await admin.createTenant('guard-a');

		expect(create).toHaveBeenCalledTimes(2);
	});

	it('keeps the holder when the gym fails to delete, so the next call tries again', async () => {
		const { admin, remove } = setup();
		await admin.createTenant('guard-a');
		remove.mockRejectedValueOnce(new Error('down'));

		await expect(admin.deleteTenant('guard-a')).rejects.toThrow('down');
		await admin.deleteTenant('guard-a');

		expect(remove).toHaveBeenCalledTimes(2);
	});

	it('does not count a vendor whose tenant creation failed', async () => {
		const { admin, create, remove } = setup();
		create.mockRejectedValueOnce(new Error('down'));

		await expect(admin.createTenant('guard-a')).rejects.toThrow('down');
		await admin.createTenant('guard-a');
		await admin.deleteTenant('guard-a');

		expect(remove).toHaveBeenCalledTimes(1);
	});

	it('gives the vendors of a tenant one state, and drops it with the tenant', async () => {
		const { admin } = setup();
		await admin.createTenant('guard-a');
		await admin.createTenant('guard-a');

		const first = admin.stateFor('guard-a');
		first.gymIds.add('made-1');
		expect(admin.stateFor('guard-a').gymIds.has('made-1')).toBe(true);
		expect(admin.stateFor('guard-b')).not.toBe(first);

		await admin.deleteTenant('guard-a');
		expect(admin.stateFor('guard-a').gymIds.has('made-1')).toBe(true);
		await admin.deleteTenant('guard-a');
		expect(admin.stateFor('guard-a').gymIds.has('made-1')).toBe(false);
	});

	it('makes the tenant again when the gym lost it, and clears what the vendors know of it', async () => {
		const { admin, create } = setup();
		await admin.createTenant('guard-a');
		admin.stateFor('guard-a').gymIds.add('made-1');
		vi.spyOn(GymAdmin.prototype, 'tenantExists').mockResolvedValue(false);

		await admin.createTenant('guard-a');

		expect(create).toHaveBeenCalledTimes(2);
		expect(admin.stateFor('guard-a').gymIds.size).toBe(0);
	});

	it('forgets the lease of a tenant that the gym lost', async () => {
		const { admin, remove } = setup();
		await admin.createTenant('guard-a');
		await admin.createTenant('guard-a');

		admin.forgetTenant('guard-a');
		await admin.createTenant('guard-a');
		await admin.deleteTenant('guard-a');

		expect(remove).toHaveBeenCalledTimes(1);
	});

	it('keeps the lease when the recovery of a 409 deletes the old tenant', async () => {
		const call = vi
			.spyOn(GymAdmin.prototype as unknown as { call: () => Promise<unknown> }, 'call')
			.mockRejectedValueOnce(new Error('gym PUT /x failed: 409 exists'))
			.mockResolvedValue({});
		const admin = new SharedTenantAdmin('http://gym');
		const remove = vi.spyOn(admin, 'deleteTenant');

		await admin.createTenant('guard-a');

		expect(remove).not.toHaveBeenCalled();
		expect(call).toHaveBeenCalledTimes(3);
		expect(call.mock.calls[1]).toEqual(['DELETE', '/_sim/v1/tenants/guard-a']);
	});

	it('keeps the shared creation when a waiting vendor fails to check the tenant', async () => {
		const { admin, create } = setup();
		await admin.createTenant('guard-a');
		vi.spyOn(GymAdmin.prototype, 'tenantExists').mockRejectedValueOnce(new Error('down'));

		await expect(admin.createTenant('guard-a')).rejects.toThrow('down');
		await admin.createTenant('guard-a');

		// The tenant stays live: no second PUT, which would meet a 409 and delete it.
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('makes the tenant again once when two vendors find it lost together, and keeps both leases', async () => {
		const { admin, create, remove } = setup();
		await admin.createTenant('guard-a');
		vi.spyOn(GymAdmin.prototype, 'tenantExists')
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(false)
			.mockResolvedValue(true);

		await Promise.all([admin.createTenant('guard-a'), admin.createTenant('guard-a')]);

		expect(create).toHaveBeenCalledTimes(2);
		expect(admin.tenantEpoch('guard-a')).toBe(1);
		await admin.deleteTenant('guard-a');
		expect(remove).not.toHaveBeenCalled();
		await admin.deleteTenant('guard-a');
		expect(remove).toHaveBeenCalledTimes(1);
	});

	it('changes the epoch of a tenant each time the guard forgets it', async () => {
		const { admin } = setup();
		await admin.createTenant('guard-a');
		expect(admin.tenantEpoch('guard-a')).toBe(0);

		admin.forgetTenant('guard-a');
		expect(admin.tenantEpoch('guard-a')).toBe(1);
		expect(admin.tenantEpoch('guard-b')).toBe(0);
	});
});
