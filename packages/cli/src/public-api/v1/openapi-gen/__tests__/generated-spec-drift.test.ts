import '../../controllers';

import {
	AppliedResultDto,
	ApplyConflictErrorDto,
	ApplyUnprocessableErrorDto,
	PromoteConflictErrorDto,
	PromotedResultDto,
	PromoteUnprocessableErrorDto,
	PromotionBranchListPublicDto,
	PromotionRepositoryListPublicDto,
} from '@n8n/api-types';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { OpenAPIV3 } from 'openapi-types';
import { parse } from 'yaml';
import fs from 'node:fs';
import path from 'node:path';

import { PromotionsPublicController } from '../../controllers/promotions.public.controller';

import { getGeneratedArtifacts } from '../generate';

/**
 * Drift guard: the `*.generated.yml` files are committed to the repo AND regenerated in place by
 * `build:data` on every build. This asserts the committed copies still match a fresh generation.
 */
const V1_DIR = path.resolve(__dirname, '../..');

describe('generated OpenAPI spec is up to date', () => {
	it.each(getGeneratedArtifacts())(
		'committed $outputPath matches a fresh generation',
		({ outputPath, content }) => {
			const committed = fs.readFileSync(path.join(V1_DIR, outputPath), 'utf8');
			expect(committed).toBe(content);
		},
	);
});

describe('Promote and Apply response documentation', () => {
	it.each([
		[
			'applyPackage',
			'promotions:apply',
			AppliedResultDto,
			ApplyConflictErrorDto,
			ApplyUnprocessableErrorDto,
		],
		[
			'continueApplyPackage',
			'promotions:apply',
			AppliedResultDto,
			ApplyConflictErrorDto,
			ApplyUnprocessableErrorDto,
		],
		[
			'promotePackage',
			'promotions:promote',
			PromotedResultDto,
			PromoteConflictErrorDto,
			PromoteUnprocessableErrorDto,
		],
	] as const)(
		'%s documents only the completed result as 200, and the other outcomes as 409 and 422',
		(handler, scope, completed, conflict, unprocessable) => {
			const route = Container.get(ControllerRegistryMetadata)
				.getControllerMetadata(PromotionsPublicController as never)
				.routes.get(handler);
			expect(route?.responseDto).toBe(completed);
			expect(route?.accessScope).toEqual({ scope, globalOnly: true });
			expect(route?.apiKeyScope).toBe(scope);
			expect(route?.licenseFeature).toBe('feat:promotions');
			expect(route?.errorResponses).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ status: 409, dto: conflict }),
					expect.objectContaining({ status: 422, dto: unprocessable }),
				]),
			);
		},
	);
});

describe('Discovery response documentation', () => {
	it.each([
		['getPromotionProviderRepositories', PromotionRepositoryListPublicDto],
		['getPromotionProviderRepositoryBranches', PromotionBranchListPublicDto],
	] as const)('%s declares its response and access gates', (handler, responseDto) => {
		const route = Container.get(ControllerRegistryMetadata)
			.getControllerMetadata(PromotionsPublicController as never)
			.routes.get(handler);
		expect(route?.responseDto).toBe(responseDto);
		expect(route?.accessScope).toEqual({ scope: 'promotions:manageProviders', globalOnly: true });
		expect(route?.apiKeyScope).toBe('promotions:manageProviders');
		expect(route?.licenseFeature).toBe('feat:promotions');
		const outputPath = `handlers/promotions/spec/paths/${handler}.generated.yml`;
		const operation = parse(
			getGeneratedArtifacts().find((artifact) => artifact.outputPath === outputPath)!.content,
		) as OpenAPIV3.OperationObject;
		expect(operation).toHaveProperty('x-required-scope', 'promotions:manageProviders');
		expect(operation.parameters).toContainEqual({
			$ref: '../../../../shared/spec/parameters/limit.yml',
		});
	});
});
