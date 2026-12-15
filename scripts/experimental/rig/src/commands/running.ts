import { readFileSync } from 'node:fs';
import { defineCommand } from 'citty';
import pc from 'picocolors';

import { requiredServices, saveTopology, sharedServices } from '../config/env-yaml';
import { displayPath } from '../config/paths';
import { listEnvNames, RigEnv } from '../environment';
import { RigError } from '../errors';
import { LogFollower, tailLines } from '../runtime/logs';
import { resolveEnv } from '../env/resolve';
import {
	DEFAULT_OWNER,
	describeOwner,
	ownerCredentials,
	passwordMinLength,
	saveOwner,
} from '../runtime/owner';
import { preflight } from '../runtime/preflight';
import { type DependencyMode, Session } from '../runtime/session';
import { openSplit, splitPanes, splitPlan } from '../runtime/split';
import { liveState, liveStates } from '../runtime/state';
import { collectStatus, type EnvStatus } from '../runtime/status';
import { type InspectMode, Supervisor } from '../runtime/supervisor';
import { serviceAddress, servicesDown, servicesUp, sharedServicesDown } from '../services/compose';
import type { Component } from '../topology/components';
import { instanceLabel } from '../topology/slots';
import { validateTopology } from '../topology/validate';
import { PrefixPrinter, printError, table, ui } from '../ui/output';
import { isInteractive, password } from '../ui/prompt';
import { openUrl } from '../integrations/browser';
import { stopEverything } from './lifecycle';
import {
	envArg,
	loadEnv,
	newSupervisor,
	offerRestart,
	parseAssignments,
	positionals,
	repeatedFlag,
	restartComponents,
	stopComponents,
} from './common';
import { RIG } from '../meta';

function inspectOption(
	args: { inspect?: boolean; 'inspect-brk'?: boolean },
	components: Component[],
): { mode: InspectMode; components: Set<string> } | undefined {
	const mode: InspectMode | undefined = args['inspect-brk']
		? 'inspect-brk'
		: args.inspect
			? 'inspect'
			: undefined;
	if (!mode) return undefined;
	return { mode, components: new Set(components.map((c) => c.name)) };
}

/** The `rig run` flags of each pane that `--split` and `rig panes` pass on. */
function paneArgs(args: {
	'auto-restart'?: boolean;
	inspect?: boolean;
	'inspect-brk'?: boolean;
}): string[] {
	return [
		...(args['auto-restart'] ? ['--auto-restart'] : []),
		...(args['inspect-brk'] ? ['--inspect-brk'] : args.inspect ? ['--inspect'] : []),
	];
}

export const upCommand = defineCommand({
	meta: { name: 'up', description: 'Start the services and all components, and show their logs' },
	args: {
		...envArg,
		'auto-restart': { type: 'boolean', description: 'Restart components when their env changes' },
		split: {
			type: 'boolean',
			description: 'Open one tmux pane for each n8n process. Each pane runs `rig run`',
		},
		inspect: {
			type: 'boolean',
			description: 'Start the n8n processes with the Node inspector (port block +5)',
		},
		'inspect-brk': {
			type: 'boolean',
			description: 'Like --inspect, and wait for a debugger before the first line',
		},
		detach: {
			type: 'boolean',
			alias: 'd',
			description:
				'Start everything in the background, wait until it is ready, and exit. `rig attach` shows the logs',
		},
	},
	async run({ args }) {
		if (args.detach && (args.split || args['auto-restart'])) {
			throw new RigError('--detach does not work with --split or --auto-restart.');
		}
		const env = loadEnv(args.env);
		const targets = env.components();
		await preflight(env, targets);
		if (args.split) {
			openSplit(env, splitPanes(env, paneArgs(args)));
			return;
		}
		const printer = new PrefixPrinter();
		const supervisor = new Supervisor({ env, printer, inspect: inspectOption(args, targets) });
		await new Session({
			env,
			supervisor,
			printer,
			targets,
			dependencies: 'none',
			autoRestart: Boolean(args['auto-restart']),
			withRunners: true,
			mode: args.detach ? 'detach' : undefined,
		}).run();
	},
});

export const runCommand = defineCommand({
	meta: {
		name: 'run',
		description:
			'Run components or roles in the foreground, for example `rig run worker-2` or `rig run worker`',
	},
	args: {
		...envArg,
		target: {
			type: 'positional',
			required: true,
			description: 'Component or role. Add more after it',
		},
		e: { type: 'string', description: 'One-off env var KEY=VALUE. Not saved. Repeat for more' },
		yes: {
			type: 'boolean',
			alias: 'y',
			description: 'Start missing dependencies in the background without a prompt',
		},
		deps: {
			type: 'boolean',
			default: true,
			description: 'Check dependencies. Use --no-deps to skip',
		},
		'wait-deps': {
			type: 'boolean',
			description: 'Wait for missing dependencies to start elsewhere, without a prompt',
		},
		services: {
			type: 'boolean',
			default: true,
			description: 'Start the services. Use --no-services when they run already',
		},
		launcher: {
			type: 'boolean',
			default: true,
			description:
				'Also run the launcher (or the direct runners) of each process. Use --no-launcher to skip',
		},
		'inherit-env': {
			type: 'boolean',
			description: 'Pass the full parent shell env to the components',
		},
		'auto-restart': { type: 'boolean', description: 'Restart components when their env changes' },
		inspect: {
			type: 'boolean',
			description: 'Start the n8n processes with the Node inspector (port block +5)',
		},
		'inspect-brk': {
			type: 'boolean',
			description: 'Like --inspect, and wait for a debugger before the first line',
		},
		detach: {
			type: 'boolean',
			alias: 'd',
			description:
				'Start the components in the background, wait until they are ready, and exit. `rig attach` shows the logs',
		},
	},
	async run({ args, rawArgs }) {
		if (args.detach && args['auto-restart']) {
			throw new RigError('--detach does not work with --auto-restart.');
		}
		// One-off values can decide which launchers and runners a process needs.
		const oneOff = parseAssignments(repeatedFlag(rawArgs, ['-e', '--e']));
		if (args.detach && (Object.keys(oneOff).length > 0 || args['inherit-env'])) {
			ui.warn(
				`-e and --inherit-env apply to this start only. A restart from \`${RIG} attach\` or \`${RIG} restart\` drops them.`,
			);
		}
		const env = loadEnv(args.env).withOverrides({
			oneOff,
			inheritEnv: Boolean(args['inherit-env']),
		});
		const names = positionals(args);
		const selected = names.flatMap((name) => env.select(name));
		if (args.launcher) {
			// A process without its launcher or runners cannot run Code nodes, so they come along.
			const hosts = new Set(selected.map((c) => c.name));
			selected.push(...env.runnerHosts().filter((l) => hosts.has(l.host.name)));
		}
		const targets = [...new Map(selected.map((c) => [c.name, c])).values()];

		await preflight(env, targets, { services: args.services });
		const printer = new PrefixPrinter();
		const supervisor = new Supervisor({
			env,
			printer,
			// Only the named components get the inspector, not the launchers or dependencies.
			inspect: inspectOption(args, selected),
		});
		const dependencies: DependencyMode = !args.deps
			? 'none'
			: args['wait-deps']
				? 'wait'
				: args.yes
					? 'background'
					: 'prompt';
		await new Session({
			env,
			supervisor,
			printer,
			targets,
			dependencies,
			autoRestart: Boolean(args['auto-restart']),
			withRunners: args.launcher,
			mode: args.detach ? 'detach' : undefined,
		}).run();
	},
});

export const attachCommand = defineCommand({
	meta: {
		name: 'attach',
		description:
			'Show the logs and the status line of the running components. q detaches, the components keep running',
	},
	args: { ...envArg },
	async run({ args }) {
		const env = loadEnv(args.env);
		const targets = env.components().filter((c) => liveState(env.paths, c.name));
		if (targets.length === 0) {
			throw new RigError(
				`No component of ${env.name} is running.`,
				`Start them with \`${RIG} up --detach\` or \`${RIG} up\`.`,
			);
		}
		const printer = new PrefixPrinter();
		const supervisor = new Supervisor({ env, printer });
		await new Session({
			env,
			supervisor,
			printer,
			targets,
			dependencies: 'none',
			autoRestart: false,
			withRunners: false,
			mode: 'attach',
		}).run();
	},
});

/** Stops all components and the services of one environment. The data stays. */
async function stopEnvironment(env: RigEnv): Promise<void> {
	if ((await stopEverything(env)).length === 0) ui.success('No component was running.');
	if (requiredServices(env.topology).length > 0) {
		await servicesDown(env.instanceKey, env.paths);
		ui.success(
			sharedServices(env.topology).length > 0
				? 'Stopped the services. The data stays. The shared services keep running.'
				: 'Stopped the services. The data stays.',
		);
	}
}

/** The instances of shared environments whose components run, and the environments that rig cannot load. */
function sharedServiceUsers(): { users: string[]; unreadable: string[] } {
	const users: string[] = [];
	const unreadable: string[] = [];
	for (const name of listEnvNames()) {
		try {
			for (const env of RigEnv.load(name).instances()) {
				if (sharedServices(env.topology).length > 0 && liveStates(env.paths).length > 0) {
					users.push(instanceLabel(name, env.instance));
				}
			}
		} catch {
			unreadable.push(name);
		}
	}
	return { users, unreadable };
}

/** Stops every environment. A failure in one instance does not stop the others. */
async function stopAllEnvironments(): Promise<void> {
	const names = listEnvNames();
	if (names.length === 0) {
		if (await sharedServicesDown()) ui.success('Stopped the shared services. The data stays.');
		ui.info('No environments.');
		return;
	}
	const failed: string[] = [];
	for (const name of names) {
		let envs: RigEnv[];
		try {
			envs = RigEnv.load(name).instances();
		} catch (error) {
			printError(error);
			failed.push(name);
			continue;
		}
		for (const env of envs) {
			const label = instanceLabel(name, env.instance);
			ui.step(pc.bold(label));
			try {
				await stopEnvironment(env);
			} catch (error) {
				printError(error);
				failed.push(label);
			}
		}
	}
	if (failed.length > 0) throw new RigError(`Could not stop ${failed.join(', ')}.`);
	if (await sharedServicesDown()) ui.success('Stopped the shared services. The data stays.');
	ui.success(`Stopped ${names.length} environment${names.length === 1 ? '' : 's'}.`);
}

export const stopCommand = defineCommand({
	meta: {
		name: 'stop',
		description:
			'Stop components. Without a target, stop all components and the services. With --all, stop every environment',
	},
	args: {
		...envArg,
		target: { type: 'positional', required: false, description: 'Component or role' },
		all: {
			type: 'boolean',
			alias: 'a',
			description: 'Stop the components and the services of every environment',
		},
	},
	async run({ args }) {
		if (args.all) {
			if (args.target || args.env) throw new RigError('--all does not take a target or --env.');
			await stopAllEnvironments();
			return;
		}
		const env = loadEnv(args.env);
		if (args.target) {
			const targets = positionals(args).flatMap((name) => env.select(name));
			const stopped = await stopComponents(newSupervisor(env), targets);
			ui.success(
				stopped.length > 0 ? `Stopped ${stopped.join(', ')}` : 'No component was running.',
			);
			return;
		}
		await stopEnvironment(env);
	},
});

export const restartCommand = defineCommand({
	meta: {
		name: 'restart',
		description: 'Restart components. They keep the terminal that shows their logs',
	},
	args: {
		...envArg,
		target: { type: 'positional', required: true, description: 'Component or role' },
	},
	async run({ args }) {
		const env = loadEnv(args.env);
		validateTopology(env.topology);
		const targets = positionals(args).flatMap((name) => env.select(name));
		await restartComponents(newSupervisor(env), targets);
	},
});

export const panesCommand = defineCommand({
	meta: {
		name: 'panes',
		description:
			'Print the panes of `rig up --split`, so another terminal multiplexer can open them',
	},
	args: {
		...envArg,
		format: { type: 'string', description: 'json or shell', default: 'json' },
		'auto-restart': { type: 'boolean', description: 'Restart components when their env changes' },
		inspect: {
			type: 'boolean',
			description: 'Start the n8n processes with the Node inspector (port block +5)',
		},
		'inspect-brk': {
			type: 'boolean',
			description: 'Like --inspect, and wait for a debugger before the first line',
		},
	},
	run({ args }) {
		const env = loadEnv(args.env);
		const plan = splitPlan(env, paneArgs(args));
		switch (args.format) {
			case 'json':
				console.log(JSON.stringify(plan, null, 2));
				return;
			case 'shell':
				if (plan.prepare) console.log(plan.prepare.command);
				for (const pane of plan.panes) console.log(pane.command);
				return;
			default:
				throw new RigError(`Unknown format "${args.format}". Use json or shell.`);
		}
	},
});

export const servicesCommand = defineCommand({
	meta: { name: 'services', description: 'Start or stop only the service containers' },
	subCommands: {
		up: defineCommand({
			meta: { name: 'up', description: 'Start the services' },
			args: { ...envArg },
			async run({ args }) {
				const env = loadEnv(args.env);
				env.registerInstance();
				const services = await servicesUp(env.instanceKey, env.topology, env.paths);
				if (services.length === 0) ui.info('This topology needs no services.');
				for (const service of services) {
					ui.success(
						`${service} is ready: ${serviceAddress(env.topology, env.paths, service, env.instanceKey)}`,
					);
				}
			},
		}),
		down: defineCommand({
			meta: { name: 'down', description: 'Stop the services. The data stays' },
			args: {
				...envArg,
				shared: {
					type: 'boolean',
					description: 'Stop the shared Postgres and Redis of all shared environments instead',
				},
				force: {
					type: 'boolean',
					description: 'With --shared: stop them also while components of shared environments run',
				},
			},
			async run({ args }) {
				if (args.shared) {
					const { users, unreadable } = sharedServiceUsers();
					if (users.length > 0 && !args.force) {
						throw new RigError(
							`Running components of ${users.join(', ')} use the shared services.`,
							`Stop them with \`${RIG} stop --env <name>\`, or add --force.`,
						);
					}
					if (unreadable.length > 0 && !args.force) {
						throw new RigError(
							`Cannot load ${unreadable.join(', ')}, so rig cannot tell whether they use the shared services.`,
							'Fix their env.yaml, or add --force.',
						);
					}
					ui.success(
						(await sharedServicesDown())
							? 'Stopped the shared services. The data stays.'
							: 'The shared services do not run.',
					);
					return;
				}
				const env = loadEnv(args.env);
				await servicesDown(env.instanceKey, env.paths);
				ui.success('Stopped the services.');
			},
		}),
	},
});

function uptime(startedAt: string): string {
	const seconds = Math.round((Date.now() - new Date(startedAt).getTime()) / 1000);
	if (seconds < 60) return `${seconds}s`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
	return `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m`;
}

export const statusCommand = defineCommand({
	meta: { name: 'status', description: 'Show services and components' },
	args: {
		...envArg,
		format: {
			type: 'string',
			description: 'text, or json for scripts and editor integrations',
			default: 'text',
		},
	},
	async run({ args }) {
		if (args.format !== 'text' && args.format !== 'json') {
			throw new RigError(`Unknown format "${args.format}". Use text or json.`);
		}
		const env = loadEnv(args.env);
		env.requireSlot();
		const status = await collectStatus(env, newSupervisor(env));
		if (args.format === 'json') {
			console.log(JSON.stringify(status, null, 2));
			return;
		}
		printStatus(status);
		if (env.topology.owner) {
			console.log(pc.dim(`\nOwner: ${describeOwner(ownerCredentials(env.paths))}`));
		}
	},
});

function printStatus(status: EnvStatus): void {
	ui.header(`${status.env} · ${status.topology}`);
	if (status.instance.id) {
		console.log(
			pc.dim(
				`Instance: ${status.instance.id}${status.instance.checkout ? ` (${displayPath(status.instance.checkout)})` : ''}`,
			),
		);
	}

	if (status.services.length > 0) {
		const rows = [[pc.dim('SERVICE'), pc.dim('STATE'), pc.dim('ADDRESS')]];
		for (const service of status.services) {
			const state = `${service.state}${service.health ? ` (${service.health})` : ''}`;
			rows.push([
				service.name,
				service.state !== 'running'
					? pc.dim(state)
					: service.health === 'unhealthy'
						? pc.red(state)
						: service.health === null || service.health === 'healthy'
							? pc.green(state)
							: pc.yellow(state),
				service.address,
			]);
		}
		console.log(`\n${table(rows)}`);
	}

	const rows = [
		[
			pc.dim('COMPONENT'),
			pc.dim('STATE'),
			pc.dim('PID'),
			pc.dim('PORTS'),
			pc.dim('UPTIME'),
			pc.dim('OWNER'),
			pc.dim('DRIFT'),
		],
	];
	for (const component of status.components) {
		const ports = component.ports.join(',');
		if (component.state === 'stopped' || !component.startedAt) {
			rows.push([component.name, pc.dim('stopped'), '', pc.dim(ports), '', '', '']);
			continue;
		}
		rows.push([
			component.name,
			component.state === 'ready' ? pc.green('ready') : pc.yellow('starting'),
			String(component.pid),
			component.inspectPort ? `${ports} ${pc.cyan(`debug:${component.inspectPort}`)}` : ports,
			uptime(component.startedAt),
			component.owner === null
				? pc.dim('background')
				: (component.owner.tty ?? `pid ${component.owner.pid}`),
			component.drift ? pc.yellow('yes') : pc.dim('no'),
		]);
	}
	console.log(`\n${table(rows)}`);
	if (status.components.some((c) => c.drift)) {
		console.log(
			pc.dim(`\nDrift: the env changed after the start. Run \`${RIG} restart <component>\`.`),
		);
	}
	const sources = new Set(status.components.map((c) => c.source).filter(Boolean));
	if (sources.size > 0) console.log(pc.dim(`\nSource: ${[...sources].join(', ')}`));
}

export const logsCommand = defineCommand({
	meta: { name: 'logs', description: 'Show the logs of components. Without a target, show all' },
	args: {
		...envArg,
		target: { type: 'positional', required: false, description: 'Component or role' },
		follow: { type: 'boolean', alias: 'f', description: 'Follow new lines' },
		lines: { type: 'string', alias: 'n', description: 'Number of lines to show', default: '100' },
		raw: {
			type: 'boolean',
			description: 'Show JSON log lines as they are. Default when the output is not a terminal',
		},
	},
	async run({ args }) {
		const env = loadEnv(args.env);
		const components = args.target
			? positionals(args).flatMap((name) => env.select(name))
			: env.components();
		const printer = new PrefixPrinter(!args.raw && process.stdout.isTTY);
		printer.register(components.map((c) => c.name));
		const count = Number(args.lines);
		if (!Number.isInteger(count) || count < 1) {
			throw new RigError('--lines must be a whole number greater than 0.');
		}
		for (const component of components) {
			printer.lines(component.name, tailLines(env.paths.log(component.name), count));
		}
		if (!args.follow) return;

		const followers = components.map(
			(component) =>
				new LogFollower(env.paths.log(component.name), (lines) =>
					printer.lines(component.name, lines),
				),
		);
		followers.forEach((f) => f.start());
		await new Promise<void>((resolve) => process.once('SIGINT', () => resolve()));
		followers.forEach((f) => f.stop());
	},
});

export const openCommand = defineCommand({
	meta: { name: 'open', description: 'Open the editor of a main in the browser' },
	args: {
		...envArg,
		target: { type: 'positional', required: false, description: 'Main component, default main-1' },
		public: { type: 'boolean', description: 'Open the public HTTPS URL of the tunnel' },
		mail: { type: 'boolean', description: 'Open the Mailpit UI with the emails of n8n' },
	},
	async run({ args }) {
		const env = loadEnv(args.env);
		env.requireSlot();
		if (args.mail) {
			const url = env.mailUrl();
			if (!url) {
				throw new RigError(
					'This environment has no mail server.',
					'Set `mail: mailpit` in env.yaml.',
				);
			}
			await openUrl(url);
			ui.info(url);
			return;
		}
		const publicUrl = args.public ? env.tunnelUrl() : undefined;
		if (args.public && !publicUrl) {
			throw new RigError(
				'The tunnel has no URL.',
				env.topology.tunnel.provider === 'cloudflare'
					? `Run \`${RIG} services up\` or \`${RIG} up\`.`
					: 'Set `tunnel: cloudflare` in env.yaml.',
			);
		}
		const url = publicUrl ?? env.editorUrl(args.target ?? 'main-1');
		await openUrl(url);
		ui.info(url);
	},
});

/** Reads the owner password from one line of stdin, or a masked prompt. */
async function readOwnerPassword(): Promise<string> {
	if (!process.stdin.isTTY) return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
	if (!isInteractive()) {
		throw new RigError('--password has no value.', 'Pipe the password to stdin.');
	}
	return await password('Owner password');
}

export const setupOwnerCommand = defineCommand({
	meta: {
		name: 'setup-owner',
		description:
			'Turn on the owner setup: the mains create the owner of n8n at start, so n8n skips its setup screen',
	},
	args: {
		...envArg,
		email: { type: 'string', description: 'Default: the saved value, or test@n8n.io' },
		password: {
			type: 'boolean',
			description: `Enter the password at a prompt, or pipe it to stdin. Default: the saved value, or ${DEFAULT_OWNER.password}`,
		},
		'first-name': { type: 'string', description: 'Default: the saved value, or Test' },
		'last-name': { type: 'string', description: 'Default: the saved value, or User' },
		restart: {
			type: 'boolean',
			description: 'Restart affected components without a prompt. --no-restart skips it',
		},
	},
	async run({ args }) {
		if (positionals(args).length > 0) {
			throw new RigError(
				'rig does not take the owner password on the command line: the shell history and the process list would keep it.',
				`Run \`${RIG} setup-owner --password\` and enter it, or pipe it to stdin.`,
			);
		}
		const env = loadEnv(args.env);
		const credentials = ownerCredentials(env.paths, {
			email: args.email,
			password: args.password ? await readOwnerPassword() : undefined,
			firstName: args['first-name'],
			lastName: args['last-name'],
		});
		const main = env.processes().find((component) => component.role === 'main');
		const minLength = passwordMinLength(
			main &&
				// Without the owner, resolving does not save a hash of the old password.
				resolveEnv(env.context({ topology: { ...env.topology, owner: false } }), main).env
					.N8N_PASSWORD_MIN_LENGTH,
		);
		saveOwner(env.paths, credentials, minLength);
		if (!env.definition.owner) saveTopology(env.paths.envYaml, { ...env.definition, owner: true });
		ui.success(`Owner of ${env.name}: ${describeOwner(credentials)}`);
		await offerRestart(env, 'main', args.restart);
	},
});
