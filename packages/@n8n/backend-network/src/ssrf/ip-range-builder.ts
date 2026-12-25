import { ensureError } from '@n8n/utils/errors/ensure-error';
import { BlockList, isIP } from 'node:net';

export interface IpRangeIssue {
	entry: string;
	error: string;
}

export interface IpRangeBuildResult {
	list: BlockList;
	issues: IpRangeIssue[];
}

/**
 * Builds a `net.BlockList` from a list of CIDR IP ranges.
 * Used for both allowlists and blocklists.
 * Invalid entries are skipped and collected into an `issues` array for the caller to log.
 */
export function buildIpRangeList(cidrRanges: readonly string[]): IpRangeBuildResult {
	const list = new BlockList();
	const issues: IpRangeIssue[] = [];

	for (const rawEntry of cidrRanges) {
		const entry = rawEntry.trim();
		if (entry.length === 0) {
			continue;
		}

		try {
			const cidr = parseCidr(entry);
			if (!cidr) {
				issues.push({ entry, error: 'Invalid CIDR notation' });
				continue;
			}

			list.addSubnet(cidr.network, cidr.prefix, cidr.family);
		} catch (e) {
			const error = ensureError(e);
			issues.push({ entry, error: `Failed to add IP range: ${error.message}` });
		}
	}

	return { list, issues };
}

/**
 * Parse and validate a CIDR entry into network, prefix, and IP family.
 */
function parseCidr(
	entry: string,
): { network: string; prefix: number; family: 'ipv4' | 'ipv6' } | null {
	// Checked with `isIP` and not zod 4's `cidrv6`, which rejects a scoped IPv6
	// network such as `fe80::1%eth0/64` that the zod 3 `.cidr()` check accepted.
	const parts = entry.split('/');
	if (parts.length !== 2 || !/^(0|[1-9]\d{0,2})$/.test(parts[1])) return null;

	const [network, prefixStr] = parts;
	const family = validateIp(network);
	if (family === null) {
		return null;
	}

	const prefix = Number(prefixStr);
	if (prefix > (family === 'ipv4' ? 32 : 128)) return null;
	return { network, prefix, family };
}

function validateIp(ip: string): 'ipv4' | 'ipv6' | null {
	const version = isIP(ip);
	if (version === 4) return 'ipv4';
	if (version === 6) return 'ipv6';
	return null;
}
