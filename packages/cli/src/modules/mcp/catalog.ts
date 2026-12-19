import { z } from 'zod';

import { type Call, type Operation, OperationError, parseInput, type Risk } from './operation';

import { apiKeyScopesSatisfy, scopesInRequirement } from '@/public-api/public-api-route-resolver';

const discovery = 'discover_operations';
const risks: Risk[] = ['read', 'write', 'destructive', 'admin'];
const route = (risk: Risk) => `${risk}_operation`;
const reserved = new Set([discovery, ...risks.map(route)]);

type Tool = Pick<Operation, 'name' | 'description' | 'risk'> & {
	inputSchema: Record<string, unknown>;
};

const request = z.strictObject({
	name: z.string().min(1),
	input: z.record(z.string(), z.unknown()),
});
const requestSchema = z.toJSONSchema(request, { io: 'input' });

const search = z.strictObject({
	name: z.string().min(1).optional(),
	query: z.string().trim().toLowerCase().optional(),
	domain: z.string().min(1).optional(),
	offset: z.int().nonnegative().optional(),
	limit: z.int().min(1).max(50).optional(),
});
const discoverTool: Tool = {
	name: discovery,
	description:
		'Use {} for domain counts, query or domain to search, or name for the input schema. Use nextOffset as offset for the next page.',
	risk: 'read',
	inputSchema: z.toJSONSchema(search, { io: 'input' }),
};

function domainOf(op: Operation) {
	return scopesInRequirement(op.scope)[0].split(':')[0];
}

function available(call: Call, op: Operation) {
	return (
		scopesInRequirement(op.scope).length > 0 &&
		apiKeyScopesSatisfy(call.scopes, op.scope) &&
		(op.enabled === undefined || op.enabled())
	);
}

function describeTool({ name, description, risk, schema }: Operation): Tool {
	return { name, description, risk, inputSchema: schema };
}

export class Catalog {
	private readonly operations = new Map<string, Operation>();

	constructor(operations: Operation[]) {
		for (const op of operations) {
			if (
				!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(op.name) ||
				reserved.has(op.name) ||
				this.operations.has(op.name)
			) {
				throw new OperationError(`Invalid or duplicate operation name: ${op.name}`);
			}
			this.operations.set(op.name, op);
		}
	}

	private visible(call: Call) {
		return [...this.operations.values()].filter((op) => available(call, op));
	}

	tools(call: Call): Tool[] {
		const visible = this.visible(call);
		const tools = visible.filter((op) => op.direct).map(describeTool);
		tools.push(discoverTool);
		for (const risk of risks) {
			if (visible.some((op) => !op.direct && op.risk === risk)) {
				tools.push({
					name: route(risk),
					description: `Run an operation with the ${risk} risk level. Use discover_operations to get its input schema.`,
					inputSchema: requestSchema,
					risk,
				});
			}
		}
		return tools;
	}

	private discover(call: Call, filters: z.output<typeof search>) {
		const operations = this.visible(call).filter((op) => !op.direct);
		const { name, domain, query = '', offset = 0, limit = 20 } = filters;
		if (name) {
			const op = operations.find((item) => item.name === name);
			if (!op) throw new OperationError('Operation not available.');
			return { ...describeTool(op), tool: route(op.risk) };
		}
		if (Object.keys(filters).length === 0) {
			const domains: Record<string, number> = {};
			for (const op of operations) {
				const domain = domainOf(op);
				domains[domain] = (domains[domain] ?? 0) + 1;
			}
			return { domains };
		}

		const matches = operations.filter(
			(op) =>
				(!domain || domainOf(op) === domain) &&
				`${op.name} ${op.description}`.toLowerCase().includes(query),
		);
		const end = offset + limit;
		return {
			operations: matches.slice(offset, end).map(({ name, description, risk }) => ({
				name,
				description,
				risk,
				tool: route(risk),
			})),
			total: matches.length,
			nextOffset: end < matches.length ? end : undefined,
		};
	}

	async execute(call: Call, name: string, input: unknown): Promise<unknown> {
		if (name === discovery) return this.discover(call, await parseInput(search, input));

		const target = reserved.has(name) ? await parseInput(request, input) : { name, input };
		const op = this.operations.get(target.name);
		if (!op || name !== (op.direct ? op.name : route(op.risk)) || !available(call, op)) {
			throw new OperationError('Operation not available.');
		}
		return await op.invoke(call, target.input);
	}
}
