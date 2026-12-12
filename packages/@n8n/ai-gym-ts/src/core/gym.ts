import { randomBytes, randomUUID } from 'node:crypto';

import type { ByteBudget } from './store';
import { Tenant } from './tenant';
import { DEFAULT_LIMITS, type GymLimits } from './types';

const MAX_TENANT_ID_LENGTH = 256;

export interface GymOptions {
	limits?: Partial<GymLimits>;
}

export interface CreateTenantOptions {
	/** Auto-generated when omitted. */
	id?: string;
}

/**
 * The limits of a Gym: the default for each limit that is `undefined`. A limit that is not a
 * positive number, or `Infinity`, is an error, so a typo does not turn a limit off.
 */
function withDefaults(limits: Partial<GymLimits>): GymLimits {
	const merged: GymLimits = { ...DEFAULT_LIMITS };
	for (const name of Object.keys(limits)) {
		if (!isLimitName(name)) throw new Error(`The Gym has no limit ${name}.`);
		const value = limits[name];
		if (value === undefined) continue;
		if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) {
			throw new Error(`The Gym limit ${name} must be a positive number or Infinity.`);
		}
		merged[name] = value;
	}
	return merged;
}

function isLimitName(name: string): name is keyof GymLimits {
	return Object.hasOwn(DEFAULT_LIMITS, name);
}

/** A Gym in this process. It holds its tenants in memory and sends nothing out of the process. */
export class Gym {
	private readonly tenants = new Map<string, Tenant>();

	/** The token keys of the live tenants, so a new tenant checks its key without a scan. */
	private readonly keys = new Set<string>();

	readonly limits: Readonly<GymLimits>;

	private readonly budget: ByteBudget;

	private closed = false;

	constructor(options: GymOptions = {}) {
		this.limits = Object.freeze(withDefaults(options.limits ?? {}));
		this.budget = { maxBytes: this.limits.maxBytes, usedBytes: 0 };
	}

	static async create(options: GymOptions = {}): Promise<Gym> {
		return new Gym(options);
	}

	async createTenant(options: CreateTenantOptions = {}): Promise<Tenant> {
		const id = this.freeId(options.id ?? randomUUID());
		let key: string;
		do key = randomBytes(7).toString('hex');
		while (this.keys.has(key));
		return this.add(new Tenant(id, key, ...this.tenantParts()));
	}

	private freeId(id: string): string {
		if (this.closed) throw new Error('The Gym is closed.');
		if (id.length === 0 || id.length > MAX_TENANT_ID_LENGTH) {
			throw new Error(`A tenant ID has 1 to ${MAX_TENANT_ID_LENGTH} characters.`);
		}
		if (this.tenants.has(id)) throw new Error(`tenant ${id} already exists`);
		if (this.tenants.size >= this.limits.maxTenants)
			throw new Error('The Gym has no free tenant slot.');
		return id;
	}

	private tenantParts() {
		return [
			this.limits,
			this.budget,
			(closed: Tenant) => {
				if (this.tenants.get(closed.id) !== closed) return;
				this.tenants.delete(closed.id);
				this.keys.delete(closed.key);
			},
		] as const;
	}

	private add(tenant: Tenant): Tenant {
		this.tenants.set(tenant.id, tenant);
		this.keys.add(tenant.key);
		return tenant;
	}

	async tenant(id: string): Promise<Tenant> {
		const tenant = this.tenants.get(id);
		if (!tenant) throw new Error(`tenant ${id} does not exist`);
		return tenant;
	}

	get tenantCount(): number {
		return this.tenants.size;
	}

	/** The bytes of records that the tenants of the Gym hold together. */
	get usedBytes(): number {
		return this.budget.usedBytes;
	}

	/** Destroys each tenant. Safe to call more than once. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const tenant of [...this.tenants.values()]) void tenant.destroy();
	}
}
