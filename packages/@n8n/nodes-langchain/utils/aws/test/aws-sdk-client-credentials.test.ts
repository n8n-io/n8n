import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { parse, simpleTraverse, AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect } from 'vitest';

/**
 * Guardrail for the AWS node/credential surface: every AWS SDK client constructed
 * here must be handed an explicit `credentials` config, and every
 * `fromTemporaryCredentials(...)` call must pass `masterCredentials` (without it the
 * SDK silently falls back to the host credential chain). The scan is structural and
 * fails closed: anything it cannot statically verify is reported as an issue rather
 * than silently passing, so a future client added in a scanned dir is caught.
 *
 * SDK `*Command` constructions are exempt: they are request payloads sent through an
 * already-credentialed client and accept no credentials. The exemption is not trusted
 * by name alone — every skipped construction is recorded and a companion test imports
 * the class from its real `@aws-sdk` module and asserts it is not client-shaped.
 *
 * Bedrock clients carry a second requirement: an explicit `authSchemePreference`. Their SDK
 * offers both SigV4 and bearer auth, and without the key it reads the preference from the
 * process environment rather than from the credentials the caller passed in.
 */

const AWS_SDK_MODULE = /^@aws-sdk\//;
const FROM_TEMPORARY_CREDENTIALS = 'fromTemporaryCredentials';
const CREDENTIAL_PROVIDERS_MODULE = '@aws-sdk/credential-providers';
const BEDROCK_CLIENT_MODULE = /^@aws-sdk\/client-bedrock/;

// The AWS node/credential surface. Forward-looking dirs (no AWS client today) are
// included so a future construction is caught automatically; each is existsSync-guarded.
const SCAN_DIRS = [
	'..', // utils/aws
	'../../../nodes/llms/LmChatAwsBedrock',
	'../../../nodes/embeddings/EmbeddingsAwsBedrock',
	'../../../../../nodes-base/credentials/common/aws',
].map((rel) => path.resolve(__dirname, rel));

// Bump when more AWS SDK clients are added to the scanned surface.
// The chat and embeddings nodes share one construction site (createBedrockRuntimeClient).
const MIN_EXPECTED_CLIENT_CONSTRUCTIONS = 1;

// Bump when more command constructions are added to the scanned surface. Keeping this
// at the real count ensures the runtime proof below never passes vacuously.
// BedrockInvokeModelEmbeddings constructs InvokeModelCommand.
const MIN_EXPECTED_COMMAND_CONSTRUCTIONS = 1;

interface ImportBinding {
	module: string;
	isAwsSdk: boolean;
	/** Original (imported) name in the source module; `*` for a namespace import. */
	importedName: string;
}

interface SkippedCommandConstruction {
	/** Exported class name in the source module (alias-resolved, so `import { X as y }` records `X`). */
	importedName: string;
	module: string;
	file: string;
}

export interface ScanResult {
	/** Number of `new <awsSdkClient>(...)` constructions found on the scanned surface. */
	clientConstructionCount: number;
	/** Human-readable description of each statically-unverifiable or missing-key finding. */
	issues: string[];
	/** `*Command` constructions exempted from the credentials check, for the runtime proof. */
	skippedCommands: SkippedCommandConstruction[];
}

// Phase-0 scope is presence-only: a `credentials` / `masterCredentials` key must be
// present. Validating the identity value behind it (e.g. rejecting discovery providers) is
// deferred. An explicit discovery-provider value such as `credentials: fromIni()` is
// intentionally NOT inspected here; that case is owned by the runtime
// awsSystemCredentialsAccess gate in getSystemCredentials(), not by this presence scan.
// Match the key by name and ignore `shorthand` so `{ region, credentials }` counts.
function hasObjectKey(objectExpression: TSESTree.ObjectExpression, keyName: string): boolean {
	return objectExpression.properties.some(
		(prop) =>
			prop.type === AST_NODE_TYPES.Property &&
			prop.key.type === AST_NODE_TYPES.Identifier &&
			prop.key.name === keyName,
	);
}

/**
 * Collects local-name -> import binding for value imports from any module. Each binding
 * records its source module and original (imported) name so callees can be resolved
 * through aliases and namespace member access. Type-only specifiers and type-only
 * declarations are skipped so a type import cannot shadow the value binding
 * (e.g. `import type { BedrockRuntimeClientConfig }` next to `import { BedrockRuntimeClient }`).
 */
function collectImportBindings(ast: TSESTree.Program): Map<string, ImportBinding> {
	const bindings = new Map<string, ImportBinding>();

	simpleTraverse(ast, {
		enter(node) {
			if (node.type !== AST_NODE_TYPES.ImportDeclaration) return;
			if (node.importKind === 'type') return;

			const module = node.source.value;
			const isAwsSdk = AWS_SDK_MODULE.test(module);

			for (const specifier of node.specifiers) {
				if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
					if (specifier.importKind === 'type') continue;
					const importedName =
						specifier.imported.type === AST_NODE_TYPES.Identifier
							? specifier.imported.name
							: specifier.imported.value;
					bindings.set(specifier.local.name, { module, isAwsSdk, importedName });
				} else if (specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier) {
					// `import * as ns from '...'` — member access (`ns.X`) is resolved later.
					bindings.set(specifier.local.name, { module, isAwsSdk, importedName: '*' });
				} else {
					// Default import — bound by local name, no original name to resolve.
					bindings.set(specifier.local.name, {
						module,
						isAwsSdk,
						importedName: specifier.local.name,
					});
				}
			}
		},
	});

	return bindings;
}

interface DeclarationIndex {
	/** Variable name -> its initializer expression (top-level/function-scope declarators). */
	initializers: Map<string, TSESTree.Expression>;
}

/**
 * Deterministic same-file declaration pre-pass. `simpleTraverse` provides no scope
 * chain, so this is a flat collection of declarator initializers by name — not real
 * scope resolution.
 */
function buildDeclarationIndex(ast: TSESTree.Program): DeclarationIndex {
	const initializers = new Map<string, TSESTree.Expression>();

	simpleTraverse(ast, {
		enter(node) {
			if (
				node.type === AST_NODE_TYPES.VariableDeclarator &&
				node.id.type === AST_NODE_TYPES.Identifier &&
				node.init
			) {
				initializers.set(node.id.name, node.init);
			}
		},
	});

	return { initializers };
}

/**
 * Resolves whether the object the construction config resolves to statically carries the
 * given key. Verification is construction-time, not whole-file: the config must be an
 * inline object literal or a same-file variable whose initializer is an object literal.
 * A post-construction `cfg.credentials = ...` assignment is deliberately NOT accepted —
 * accepting it (scope/order-blind) would let an unrelated assignment mask a genuinely
 * missing key. All real sites use a `{ region, credentials }` initializer, so this holds.
 */
function configHasKey(
	arg: TSESTree.CallExpressionArgument,
	keyName: string,
	declarations: DeclarationIndex,
): boolean {
	if (arg.type === AST_NODE_TYPES.ObjectExpression) {
		return hasObjectKey(arg, keyName);
	}

	if (arg.type === AST_NODE_TYPES.Identifier) {
		const init = declarations.initializers.get(arg.name);
		if (init?.type === AST_NODE_TYPES.ObjectExpression) {
			return hasObjectKey(init, keyName);
		}
	}

	return false;
}

// `authSchemePreference` must resolve to exactly `['sigv4']`. Presence alone would let
// `['httpBearerAuth']` through, which is the selection this scan exists to prevent.
function configPinsSigv4(
	arg: TSESTree.CallExpressionArgument,
	declarations: DeclarationIndex,
): boolean {
	const object =
		arg.type === AST_NODE_TYPES.ObjectExpression
			? arg
			: arg.type === AST_NODE_TYPES.Identifier
				? declarations.initializers.get(arg.name)
				: undefined;
	if (object?.type !== AST_NODE_TYPES.ObjectExpression) return false;

	const property = object.properties.find(
		(prop) =>
			prop.type === AST_NODE_TYPES.Property &&
			prop.key.type === AST_NODE_TYPES.Identifier &&
			prop.key.name === 'authSchemePreference',
	);
	if (property?.type !== AST_NODE_TYPES.Property) return false;

	const value =
		property.value.type === AST_NODE_TYPES.Identifier
			? declarations.initializers.get(property.value.name)
			: property.value;
	if (value?.type !== AST_NODE_TYPES.ArrayExpression) return false;

	return (
		value.elements.length === 1 &&
		value.elements[0]?.type === AST_NODE_TYPES.Literal &&
		value.elements[0].value === 'sigv4'
	);
}

export function scanSourceForAwsCredentialIssues(
	source: string,
	filename = '<inline>',
): ScanResult {
	const ast = parse(source, { jsx: false, range: true });
	const imports = collectImportBindings(ast);
	const declarations = buildDeclarationIndex(ast);

	const issues: string[] = [];
	const skippedCommands: SkippedCommandConstruction[] = [];
	let clientConstructionCount = 0;

	simpleTraverse(ast, {
		enter(node) {
			// `new <awsSdkClient>(config)` must receive explicit `credentials`. Covers a bare
			// `new STSClient(...)` and namespace-member `new ns.STSClient(...)` where `ns` is an
			// `@aws-sdk/*` namespace import; the latter would otherwise slip the net as a
			// credential-less client. `*Command` constructions (matched on the alias-resolved
			// exported name, so a `Command`-named local alias of a client cannot dodge the check)
			// are recorded for the runtime proof instead of being verified.
			if (node.type === AST_NODE_TYPES.NewExpression) {
				const construction = resolveAwsSdkConstruction(node.callee, imports);
				if (construction?.importedName.endsWith('Command')) {
					skippedCommands.push({
						importedName: construction.importedName,
						module: construction.module,
						file: filename,
					});
				} else if (construction) {
					clientConstructionCount += 1;
					const [arg] = node.arguments;

					if (!arg) {
						issues.push(
							`new ${construction.displayName}() constructed without a config argument in ${filename}`,
						);
					} else {
						if (!configHasKey(arg, 'credentials', declarations)) {
							issues.push(
								`cannot statically verify credentials for new ${construction.displayName}(${describeArg(arg)}) in ${filename}`,
							);
						}
						if (
							BEDROCK_CLIENT_MODULE.test(construction.module) &&
							!configPinsSigv4(arg, declarations)
						) {
							issues.push(
								`cannot statically verify authSchemePreference is ['sigv4'] for new ${construction.displayName}(${describeArg(arg)}) in ${filename}`,
							);
						}
					}
				}
			}

			// `fromTemporaryCredentials({ ... })` must pass `masterCredentials`. Resolved through
			// the import binding so an aliased import (`{ fromTemporaryCredentials as ftc }`) or a
			// namespace member (`creds.fromTemporaryCredentials(...)`) is caught too.
			if (
				node.type === AST_NODE_TYPES.CallExpression &&
				calleeIsFromTemporaryCredentials(node.callee, imports)
			) {
				const [arg] = node.arguments;
				if (arg?.type !== AST_NODE_TYPES.ObjectExpression) {
					issues.push(
						`cannot statically verify masterCredentials for ${FROM_TEMPORARY_CREDENTIALS}(...) in ${filename}`,
					);
				} else if (!hasObjectKey(arg, 'masterCredentials')) {
					issues.push(
						`${FROM_TEMPORARY_CREDENTIALS}(...) missing masterCredentials in ${filename}`,
					);
				}
			}
		},
	});

	return { clientConstructionCount, issues, skippedCommands };
}

interface AwsSdkConstruction {
	/** As written at the call site (local alias or `ns.Member`), for issue messages. */
	displayName: string;
	/** Exported name in the source module, for classification and runtime lookup. */
	importedName: string;
	module: string;
}

/**
 * Resolves the AWS SDK class a `new` callee constructs, or undefined for non-SDK callees.
 * Handles an Identifier bound to an `@aws-sdk/*` import and a `ns.Member` member where `ns`
 * is an `@aws-sdk/*` namespace import.
 */
function resolveAwsSdkConstruction(
	callee: TSESTree.Expression,
	imports: Map<string, ImportBinding>,
): AwsSdkConstruction | undefined {
	if (callee.type === AST_NODE_TYPES.Identifier) {
		const binding = imports.get(callee.name);
		if (!binding?.isAwsSdk) return undefined;
		return {
			displayName: callee.name,
			importedName: binding.importedName,
			module: binding.module,
		};
	}

	if (
		callee.type === AST_NODE_TYPES.MemberExpression &&
		!callee.computed &&
		callee.object.type === AST_NODE_TYPES.Identifier &&
		callee.property.type === AST_NODE_TYPES.Identifier
	) {
		const binding = imports.get(callee.object.name);
		if (binding?.isAwsSdk && binding.importedName === '*') {
			return {
				displayName: `${callee.object.name}.${callee.property.name}`,
				importedName: callee.property.name,
				module: binding.module,
			};
		}
	}

	return undefined;
}

/**
 * Whether a call's callee resolves to `fromTemporaryCredentials` imported from
 * `@aws-sdk/credential-providers`, via either a (possibly aliased) named import on an
 * Identifier callee or a namespace member on a MemberExpression callee.
 */
function calleeIsFromTemporaryCredentials(
	callee: TSESTree.Expression,
	imports: Map<string, ImportBinding>,
): boolean {
	if (callee.type === AST_NODE_TYPES.Identifier) {
		const binding = imports.get(callee.name);
		return (
			binding?.module === CREDENTIAL_PROVIDERS_MODULE &&
			binding.importedName === FROM_TEMPORARY_CREDENTIALS
		);
	}

	if (
		callee.type === AST_NODE_TYPES.MemberExpression &&
		!callee.computed &&
		callee.object.type === AST_NODE_TYPES.Identifier &&
		callee.property.type === AST_NODE_TYPES.Identifier &&
		callee.property.name === FROM_TEMPORARY_CREDENTIALS
	) {
		const binding = imports.get(callee.object.name);
		return binding?.module === CREDENTIAL_PROVIDERS_MODULE && binding.importedName === '*';
	}

	return false;
}

function describeArg(arg: TSESTree.CallExpressionArgument): string {
	if (arg.type === AST_NODE_TYPES.Identifier) return arg.name;
	if (arg.type === AST_NODE_TYPES.CallExpression) return 'call-expression';
	return arg.type;
}

function collectTsFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			for (const nested of collectTsFiles(fullPath)) results.push(nested);
		} else if (
			entry.isFile() &&
			entry.name.endsWith('.ts') &&
			!entry.name.endsWith('.test.ts') &&
			!entry.name.endsWith('.d.ts')
		) {
			results.push(fullPath);
		}
	}
	return results;
}

function scanSurface(): ScanResult {
	const aggregate: ScanResult = { clientConstructionCount: 0, issues: [], skippedCommands: [] };

	for (const dir of SCAN_DIRS) {
		if (!existsSync(dir)) continue;
		for (const file of collectTsFiles(dir)) {
			const result = scanSourceForAwsCredentialIssues(readFileSync(file, 'utf8'), file);
			aggregate.clientConstructionCount += result.clientConstructionCount;
			aggregate.issues = aggregate.issues.concat(result.issues);
			aggregate.skippedCommands = aggregate.skippedCommands.concat(result.skippedCommands);
		}
	}

	return aggregate;
}

describe('AWS SDK client credentials guardrail (real surface)', () => {
	const result = scanSurface();

	it('finds at least the known AWS SDK client constructions', () => {
		expect(result.clientConstructionCount).toBeGreaterThanOrEqual(
			MIN_EXPECTED_CLIENT_CONSTRUCTIONS,
		);
	});

	it('constructs every AWS SDK client with explicit credentials, masterCredentials and auth scheme', () => {
		expect(result.issues).toEqual([]);
	});

	it('finds at least the known AWS SDK command constructions', () => {
		expect(result.skippedCommands.length).toBeGreaterThanOrEqual(
			MIN_EXPECTED_COMMAND_CONSTRUCTIONS,
		);
	});

	it('proves every exempted command construction is a request class, not a client', async () => {
		for (const skipped of result.skippedCommands) {
			const module = (await import(skipped.module)) as Record<string, unknown>;
			const constructor = module[skipped.importedName];
			// Fail closed: the exempted name must exist in its module and must not be
			// client-shaped (SDK clients expose `send` on the prototype; commands do not).
			expect(
				constructor,
				`${skipped.module} does not export ${skipped.importedName} (${skipped.file})`,
			).toBeTypeOf('function');
			const prototype = (constructor as { prototype?: object }).prototype ?? {};
			expect(
				'send' in prototype,
				`${skipped.importedName} is client-shaped and must not be exempted from the credentials check (${skipped.file})`,
			).toBe(false);
		}
	});
});

describe('scanSourceForAwsCredentialIssues controls', () => {
	const stsImport = "import { STSClient } from '@aws-sdk/client-sts';";
	const stsNamespaceImport = "import * as sts from '@aws-sdk/client-sts';";
	const bedrockImport = "import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';";

	it('(a) flags an inline client config missing credentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${stsImport}\nconst c = new STSClient({ region: 'us-east-1' });`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain('cannot statically verify credentials for new STSClient');
	});

	it('(b) flags a variable client config missing credentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${stsImport}\nconst cfg = { region: 'us-east-1' };\nconst c = new STSClient(cfg);`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain(
			'cannot statically verify credentials for new STSClient(cfg)',
		);
	});

	it('(c) accepts a variable client config carrying credentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${stsImport}\nconst credentials = {};\nconst cfg = { region: 'us-east-1', credentials };\nconst c = new STSClient(cfg);`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toEqual([]);
	});

	it('(d) flags fromTemporaryCredentials missing masterCredentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`import { ${FROM_TEMPORARY_CREDENTIALS} } from '${CREDENTIAL_PROVIDERS_MODULE}';\nconst p = ${FROM_TEMPORARY_CREDENTIALS}({ params: {} });`,
		);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain('missing masterCredentials');
	});

	it('(e) fails closed on an unresolvable client config argument', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${stsImport}\nconst c = new STSClient(getCfg());`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain(
			'cannot statically verify credentials for new STSClient(call-expression)',
		);
	});

	it('does not flag non-@aws-sdk client constructions', () => {
		const result = scanSourceForAwsCredentialIssues(
			"import { ProjectsClient } from '@google-cloud/resource-manager';\nconst c = new ProjectsClient({});",
		);
		expect(result.clientConstructionCount).toBe(0);
		expect(result.issues).toEqual([]);
	});

	it('(f) flags a namespace-member client construction missing credentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${stsNamespaceImport}\nconst c = new sts.STSClient({ region: 'us-east-1' });`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain(
			'cannot statically verify credentials for new sts.STSClient',
		);
	});

	it('(g) flags an aliased fromTemporaryCredentials missing masterCredentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`import { ${FROM_TEMPORARY_CREDENTIALS} as ftc } from '${CREDENTIAL_PROVIDERS_MODULE}';\nconst p = ftc({ params: {} });`,
		);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain('missing masterCredentials');
	});

	it('(h) flags a namespace-member fromTemporaryCredentials missing masterCredentials', () => {
		const result = scanSourceForAwsCredentialIssues(
			`import * as creds from '${CREDENTIAL_PROVIDERS_MODULE}';\nconst p = creds.${FROM_TEMPORARY_CREDENTIALS}({ params: {} });`,
		);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain('missing masterCredentials');
	});

	it('(i) still flags credentials assigned after construction (assignment does not satisfy)', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${stsImport}\nconst cfg = { region: 'us-east-1' };\nconst c = new STSClient(cfg);\ncfg.credentials = {};`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain(
			'cannot statically verify credentials for new STSClient(cfg)',
		);
	});

	it('(j) skips but records command constructions (bare, aliased, namespace-member)', () => {
		const result = scanSourceForAwsCredentialIssues(
			"import { InvokeModelCommand, ConverseCommand as cc } from '@aws-sdk/client-bedrock-runtime';\n" +
				"import * as bedrock from '@aws-sdk/client-bedrock-runtime';\n" +
				"const a = new InvokeModelCommand({ modelId: 'm' });\n" +
				'const b = new cc({});\n' +
				"const c = new bedrock.InvokeModelCommand({ modelId: 'm' });",
		);
		expect(result.clientConstructionCount).toBe(0);
		expect(result.issues).toEqual([]);
		expect(result.skippedCommands.map((s) => s.importedName)).toEqual([
			'InvokeModelCommand',
			'ConverseCommand',
			'InvokeModelCommand',
		]);
		expect(result.skippedCommands[0].module).toBe('@aws-sdk/client-bedrock-runtime');
	});

	it('(l) flags a bedrock client config missing authSchemePreference', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${bedrockImport}\nconst credentials = {};\nconst c = new BedrockRuntimeClient({ region: 'us-east-1', credentials });`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain(
			"cannot statically verify authSchemePreference is ['sigv4'] for new BedrockRuntimeClient",
		);
	});

	it('(n) flags a bedrock client config that prefers bearer auth', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${bedrockImport}\nconst credentials = {};\nconst cfg = { region: 'us-east-1', credentials, authSchemePreference: ['httpBearerAuth'] };\nconst c = new BedrockRuntimeClient(cfg);`,
		);
		expect(result.issues[0]).toContain(
			"cannot statically verify authSchemePreference is ['sigv4'] for new BedrockRuntimeClient",
		);
	});

	it('(o) flags a bedrock client config that lists sigv4 alongside another scheme', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${bedrockImport}\nconst credentials = {};\nconst cfg = { region: 'us-east-1', credentials, authSchemePreference: ['sigv4', 'httpBearerAuth'] };\nconst c = new BedrockRuntimeClient(cfg);`,
		);
		expect(result.issues[0]).toContain(
			"cannot statically verify authSchemePreference is ['sigv4'] for new BedrockRuntimeClient",
		);
	});

	it('(m) accepts a bedrock client config carrying credentials and authSchemePreference', () => {
		const result = scanSourceForAwsCredentialIssues(
			`${bedrockImport}\nconst credentials = {};\nconst cfg = { region: 'us-east-1', credentials, authSchemePreference: ['sigv4'] };\nconst c = new BedrockRuntimeClient(cfg);`,
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.issues).toEqual([]);
	});

	it('(k) does not exempt a client aliased to a Command-like local name', () => {
		const result = scanSourceForAwsCredentialIssues(
			"import { STSClient as FooCommand } from '@aws-sdk/client-sts';\nconst c = new FooCommand({ region: 'us-east-1' });",
		);
		expect(result.clientConstructionCount).toBe(1);
		expect(result.skippedCommands).toEqual([]);
		expect(result.issues).toHaveLength(1);
		expect(result.issues[0]).toContain('cannot statically verify credentials for new FooCommand');
	});
});
