/**
 * Scope extraction for check-released-scopes.mjs, kept pure and separate so it
 * is testable without a network call or a build.
 */

/**
 * Properties of a credential including inherited ones, child wins. Mirrors
 * `CredentialTypes.collectProperties` (packages/cli/src/credential-types.ts):
 * a credential with no `extends` keeps all of its own properties. Every other
 * property goes through `mergeNodeProperties`, which drops a `doNotInherit`
 * property. That includes the own properties of an extending credential and
 * the properties of a parent. `seen` is copied per branch so a shared ancestor
 * still resolves for the second parent.
 */
export const resolveProperties = (credentials, name, seen = new Set(), asParent = false) => {
	const resolved = new Map();
	if (seen.has(name)) return resolved;
	seen.add(name);

	const credential = credentials.get(name);
	const parents = credential?.extends ?? [];
	for (const parent of parents) {
		for (const [key, value] of resolveProperties(credentials, parent, new Set(seen), true))
			resolved.set(key, value);
	}
	const merged = asParent || credential?.extends !== undefined;
	for (const property of credential?.properties ?? []) {
		if (merged && property.doNotInherit) continue;
		resolved.set(property.name, property.default);
	}
	return resolved;
};

/**
 * Matches the literal else-branch of a scope expression that ends in it, e.g.
 * `={{$self["customScopes"] ? $self["enabledScopes"] : "openid User.Read"}}`.
 * Only trusted for a single-conditional `={{...}}` wrapper, see below.
 */
const LITERAL_FALLBACK = /:\s*(['"])([^'"]*)\1\s*\}\}$/;

/** A `$self["name"]` or `$self['name']` reference, which holds no scope. */
const SELF_REFERENCE = /\$self\[(['"])[^'"]*\1\]/g;

/**
 * One `={{...}}` around the whole value, with one conditional in it. A second
 * `{{` means literals sit outside the interpolation, and a second `?` means the
 * tail literal is the last branch of a chain rather than the whole scope set.
 * Either way the regex match would be a subset of the real scopes.
 */
const isSingleConditionalWrapper = (raw) =>
	raw.startsWith('={{') && raw.indexOf('{{', 3) === -1 && (raw.match(/\?/g) ?? []).length <= 1;

/**
 * The then-branch holds no string literal, only references such as
 * `$self["enabledScopes"]`. A literal there is a second scope set that the
 * else-branch does not show, so the value is not readable as one set.
 */
const hasNoLiteralThenBranch = (raw, fallbackIndex) =>
	!/['"]/.test(raw.slice(raw.indexOf('?') + 1, fallbackIndex).replace(SELF_REFERENCE, ''));

const splitScopes = (scopes) => new Set(scopes.split(/[\s,]+/).filter(Boolean));

/**
 * Every scope token that the string literals of an expression can grant: the
 * text outside `{{...}}` and each quoted string inside it. `$self[...]` keys
 * and the operands of a comparison (`$self["actor"] === "app"`) are not scopes,
 * so they are left out. This is a superset of what any one configuration
 * grants, which is what a removal check needs: a token that disappears from
 * every literal can no longer be granted by any configuration.
 *
 * Template literals and escaped quotes are not read. No credential uses them
 * in a scope default today.
 */
export const literalTokens = (source) => {
	const texts = [];
	const parts = source.replace(/^=/, '').split(/\{\{([\s\S]*?)\}\}/);
	for (const [index, part] of parts.entries()) {
		// Even indexes are the text between interpolations, odd ones are inside.
		if (index % 2 === 0) {
			texts.push(part);
			continue;
		}
		let code = part.replace(SELF_REFERENCE, ' ');
		// Arguments of a method call, such as `.includes("offline_access")`, are
		// inputs to a check and not scopes. Inner calls go first, so repeat.
		for (let previous; previous !== code; ) {
			previous = code;
			code = code.replace(/\.\w+\([^()]*\)/g, ' ');
		}
		code = code.replace(/[=!]==?\s*(['"])[^'"]*\1/g, ' ').replace(/(['"])[^'"]*\1\s*[=!]==?/g, ' ');
		for (const [, , text] of code.matchAll(/(['"])([^'"]*)\1/g)) texts.push(text);
	}
	return splitScopes(texts.join(' '));
};

/**
 * A credential's `scope` default is one of two shapes:
 *
 * 1. A plain list: `'users:read webhooks:write'`, or comma separated.
 * 2. An expression. Only one form is readable: a single `={{...}}` wrapper with
 *    one conditional, references only in its then-branch, and a literal
 *    else-branch that is the whole tail. That is what every credential with
 *    custom-scope support looks like. Everything else (a chained `.replace()`,
 *    string concatenation, literals spliced around several `{{...}}` blocks, a
 *    literal in both branches) is opaque.
 *
 * Anything else must stay opaque even when the regex happens to match: LinkedIn
 * is `=w_member_social{{...}}{{... : ",profile,email,openid"}}`, where the tail
 * literal is one conditional branch and not the scope set. Reporting
 * `{profile, email, openid}` there hides the removal of `w_member_social`, and a
 * wrong scope set is worse than an unparsed one.
 *
 * @returns {{kind: 'literal', scopes: Set<string>, source: string} | {kind: 'opaque', source: string}}
 */
export const parseScopeDefault = (rawDefault) => {
	if (isSingleConditionalWrapper(rawDefault)) {
		const fallback = LITERAL_FALLBACK.exec(rawDefault);
		return fallback && hasNoLiteralThenBranch(rawDefault, fallback.index)
			? { kind: 'literal', scopes: splitScopes(fallback[2]), source: rawDefault }
			: { kind: 'opaque', source: rawDefault };
	}

	if (rawDefault.includes('{{')) return { kind: 'opaque', source: rawDefault };

	// A leading `=` marks an expression and is not part of the first scope.
	// Without stripping it, `=openid ...` and `openid ...` compare as a removal
	// plus an addition.
	return {
		kind: 'literal',
		scopes: splitScopes(rawDefault.replace(/^=/, '')),
		source: rawDefault,
	};
};

/**
 * Every credential mapped to its parsed scope default, an empty literal set when
 * it declares no scopes. A credential that lost its scopes entirely has to stay
 * in the map: that is the worst removal there is, and skipping empties hides it.
 */
export const scopesByCredential = (list) => {
	const credentials = new Map(list.map((credential) => [credential.name, credential]));
	const scopes = new Map();
	for (const name of credentials.keys()) {
		const scope = resolveProperties(credentials, name).get('scope');
		scopes.set(
			name,
			typeof scope === 'string' && scope !== ''
				? parseScopeDefault(scope)
				: { kind: 'literal', scopes: new Set(), source: '' },
		);
	}
	return scopes;
};

/**
 * The scopes a parsed default can grant. Matching on whole tokens matters:
 * `Group.ReadWrite.All` does not keep `Group.Read.All`, which is the Teams
 * change (#28141) this check exists for.
 */
const grantedScopes = (parsed) =>
	parsed.kind === 'literal' ? parsed.scopes : literalTokens(parsed.source);

/**
 * Diffs two scope maps. Pure, so the decision of what fails is testable without
 * a network call or a build.
 *
 * A credential missing from `current` is skipped: that is a credential removal,
 * which has its own deprecation path and is not what this guards.
 *
 * `removals` fail the check. Every scope that the released default can grant
 * must stay grantable. When both sides are readable, it must stay in the set.
 * Else it must stay a token in a string literal of the new default. A change
 * that keeps every scope token whole (parens, a `.replace()` for a placeholder,
 * concatenation of whole scopes) fails nothing. Concatenation that splits one
 * scope into parts fails, and needs an entry in `scope-removals.json`.
 *
 * `advisories` list every change to a computed default. A token that is still
 * present does not prove that the same settings still grant it.
 */
export const diffScopes = (released, current, isAllowed = () => false) => {
	const removals = [];
	const advisories = [];

	for (const [credential, before] of released) {
		const after = current.get(credential);
		if (!after) continue;

		const granted = grantedScopes(after);
		for (const scope of grantedScopes(before)) {
			if (granted.has(scope)) continue;
			if (isAllowed(credential, { scope })) continue;
			removals.push({ credential, scope });
		}

		if ((before.kind === 'opaque' || after.kind === 'opaque') && before.source !== after.source) {
			advisories.push({ credential, from: before.source, to: after.source });
		}
	}

	return { removals, advisories };
};
