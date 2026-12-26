export class GymClient {
	constructor(
		private readonly url: string,
		private readonly harnessToken: string,
	) {}

	async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
		const response = await fetch(`${this.url}${path}`, {
			method,
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${this.harnessToken}`,
			},
			body: JSON.stringify(body),
		});
		if (!response.ok) throw new Error(`Gym admin ${method} failed (${response.status})`);
		return (await response.json()) as T;
	}
}
