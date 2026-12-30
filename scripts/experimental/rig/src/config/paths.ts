import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { RigError } from '../errors';
import { ENV_NAME_PATTERN } from './env-yaml';

function xdg(variable: string, fallback: string): string {
	const value = process.env[variable];
	return value && value.length > 0 ? value : join(homedir(), fallback);
}

export function configDir(): string {
	return process.env.RIG_CONFIG_DIR || join(xdg('XDG_CONFIG_HOME', '.config'), 'rig');
}

export function dataDir(): string {
	return process.env.RIG_DATA_DIR || join(xdg('XDG_DATA_HOME', '.local/share'), 'rig');
}

export function cacheDir(): string {
	return process.env.RIG_CACHE_DIR || join(xdg('XDG_CACHE_HOME', '.cache'), 'rig');
}

export function globalConfigFile(): string {
	return join(configDir(), 'config.yaml');
}

/** Reusable env snippets that environments turn on with `rig profile on`. */
export function profilesDir(): string {
	return join(configDir(), 'profiles');
}

export function profileFile(name: string): string {
	return join(profilesDir(), `${name}.env`);
}

/** Stored n8n licenses that environments use with `license: <name>` in env.yaml. */
export function licensesDir(): string {
	return join(configDir(), 'licenses');
}

export function licenseFile(name: string): string {
	return join(licensesDir(), `${name}.env`);
}

/** Secrets for every environment, for example license keys. */
export function globalSecretsFile(): string {
	return join(configDir(), 'secrets.env');
}

/** The key that encrypts secrets, when no OS keystore is available. */
export function secretsKeyFile(): string {
	return join(configDir(), 'secrets.key');
}

/** A path for messages: `~` instead of the home directory. */
export function displayPath(path: string): string {
	const home = homedir();
	return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export function envsDir(): string {
	return join(dataDir(), 'envs');
}

export function listEnvNames(): string[] {
	if (!existsSync(envsDir())) return [];
	return readdirSync(envsDir(), { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(envsDir(), entry.name, 'env.yaml')))
		.map((entry) => entry.name)
		.sort();
}

export function envPaths(name: string): EnvPaths {
	if (!ENV_NAME_PATTERN.test(name)) {
		throw new RigError(
			`Invalid environment name "${name}". Use lowercase letters, digits, and dashes.`,
		);
	}
	return new EnvPaths(join(envsDir(), name));
}

export function currentEnvFile(): string {
	return join(dataDir(), 'current');
}

export function expandHome(path: string): string {
	if (path === '~') return homedir();
	if (path.startsWith('~/')) return join(homedir(), path.slice(2));
	return resolve(path);
}

/**
 * All paths of one environment. The definition is in `root`. The files of one
 * instance are in `instanceRoot`, which is `root` for the first instance.
 */
export class EnvPaths {
	constructor(
		readonly root: string,
		readonly instanceRoot = root,
	) {}

	/** The paths of a further instance of this environment. */
	instance(id: string): EnvPaths {
		if (!ENV_NAME_PATTERN.test(id)) {
			throw new RigError(
				`Invalid instance id "${id}" in ${displayPath(this.instancesFile)}.`,
				'Use lowercase letters, digits, and dashes.',
			);
		}
		return new EnvPaths(this.root, join(this.root, 'instances', id));
	}

	/** The checkout and slot of each instance. */
	get instancesFile() {
		return join(this.root, 'instances.json');
	}

	get envYaml() {
		return join(this.root, 'env.yaml');
	}

	get layersDir() {
		return join(this.root, 'env');
	}

	layerFile(layer: string) {
		return join(this.layersDir, `${layer}.env`);
	}

	get secrets() {
		return join(this.root, 'secrets.env');
	}

	get compose() {
		return join(this.instanceRoot, 'compose.yaml');
	}

	/** Present once an instance of the environment started the shared services. */
	get sharedServicesMarker() {
		return join(this.root, 'shared-services');
	}

	get postgresInit() {
		return join(this.instanceRoot, 'postgres-init.sql');
	}

	launcherConfig(host: string) {
		return join(this.instanceRoot, 'launcher', `${host}.json`);
	}

	get dataRoot() {
		return join(this.instanceRoot, 'data');
	}

	userFolder(component: string) {
		return join(this.dataRoot, component);
	}

	get storage() {
		return join(this.dataRoot, 'storage');
	}

	get logsDir() {
		return join(this.instanceRoot, 'logs');
	}

	log(component: string) {
		return join(this.logsDir, `${component}.log`);
	}

	previousLog(component: string) {
		return join(this.logsDir, `${component}.1.log`);
	}

	get stateDir() {
		return join(this.instanceRoot, 'state');
	}

	/** The public URL of the tunnel, written when the tunnel connects. */
	get tunnelState() {
		return join(this.stateDir, 'tunnel.json');
	}

	/** The CA and the certificates of the engine planes, with `engineTls`. */
	get engineTlsDir() {
		return join(this.instanceRoot, 'engine-tls');
	}

	state(component: string) {
		return join(this.stateDir, `${component}.json`);
	}
}
