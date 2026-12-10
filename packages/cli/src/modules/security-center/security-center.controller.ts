import type {
	SecurityCenterFixResult,
	SecurityCenterOverview,
	SecurityCenterRuleDetail,
} from '@n8n/api-types';
import { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Param, Post, RestController } from '@n8n/decorators';
import { Response } from 'express';

import { securityCenterCsvFilename, toSecurityCenterCsv } from './security-center-csv';
import { SecurityCenterService } from './security-center.service';

@RestController('/security-center')
export class SecurityCenterController {
	constructor(private readonly securityCenterService: SecurityCenterService) {}

	@Get('/rules')
	@GlobalScope('securityCenter:list')
	async listRules(): Promise<SecurityCenterOverview> {
		return await this.securityCenterService.getOverview();
	}

	@Post('/rules/refresh')
	@GlobalScope('securityCenter:manage')
	async refresh(): Promise<SecurityCenterOverview> {
		return await this.securityCenterService.refresh();
	}

	/**
	 * The overview as a CSV download, as in the migration report. Declared before
	 * `/rules/:ruleId`, which would otherwise read `export` as a rule id.
	 */
	@Get('/rules/export')
	@GlobalScope('securityCenter:list')
	async exportRules(_req: AuthenticatedRequest, res: Response): Promise<void> {
		const csv = toSecurityCenterCsv(await this.securityCenterService.getOverview());
		res.setHeader('Content-Type', 'text/csv; charset=utf-8');
		res.setHeader(
			'Content-Disposition',
			`attachment; filename="${securityCenterCsvFilename(new Date())}"`,
		);
		// A cross-origin editor, as in local development, reads the file name only when exposed.
		res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
		// A byte order mark makes Excel read the file as UTF-8, as in the migration report.
		res.send(`\uFEFF${csv}`);
	}

	@Get('/rules/:ruleId')
	@GlobalScope('securityCenter:list')
	async getRule(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('ruleId') ruleId: string,
	): Promise<SecurityCenterRuleDetail> {
		return await this.securityCenterService.getRuleDetail(ruleId);
	}

	@Post('/rules/:ruleId/fix')
	@GlobalScope('securityCenter:manage')
	async fix(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('ruleId') ruleId: string,
	): Promise<SecurityCenterFixResult> {
		return await this.securityCenterService.fix(ruleId, req.user);
	}
}
