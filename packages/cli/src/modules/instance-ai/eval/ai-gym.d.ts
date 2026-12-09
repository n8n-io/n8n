// The part of the AI Gym SDK that the eval uses. The package is not a dependency of n8n
// yet: an eval instance installs it. Delete this file when it becomes one.
declare module '@n8n/ai-gym' {
	export class Tenant {
		run<T>(
			options: { services?: string[]; hosts?: string[]; unmatched?: 'passthrough' | 'block' },
			fn: () => T | Promise<T>,
		): T | Promise<T>;
	}

	export class Gym {
		static create(options?: { clock?: 'deterministic' | 'wall' }): Promise<Gym>;
		admin(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
		tenant(id: string): Promise<Tenant>;
	}
}
