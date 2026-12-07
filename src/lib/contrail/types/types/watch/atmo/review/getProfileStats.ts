import type {} from '@atcute/lexicons';
import * as v from '@atcute/lexicons/validations';
import type {} from '@atcute/lexicons/ambient';

const _mainSchema = /*#__PURE__*/ v.query(
	"watch.atmo.review.getProfileStats",
	{
		"params": /*#__PURE__*/ v.object(
			{
				"actor": /*#__PURE__*/ v.didString(),
				/**
				 * Four-digit UTC year; defaults to the current one.
				 */
				"year": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
			}
		),
		"output": {
			"type": "lex",
			"schema": /*#__PURE__*/ v.object(
				{
					/**
					 * @minimum 0
					 */
					"watched": /*#__PURE__*/ v.integer(),
					/**
					 * @minimum 0
					 */
					"watchedThisYear": /*#__PURE__*/ v.integer(),
				}
			),
		}
	}
);
type main$schematype = typeof _mainSchema;

export interface mainSchema extends main$schematype {}
export const mainSchema = _mainSchema as mainSchema;

export interface $params extends v.InferInput<mainSchema['params']> {}

export interface $output extends v.InferXRPCBodyInput<mainSchema['output']> {}
declare module '@atcute/lexicons/ambient' {
	interface XRPCQueries {
		"watch.atmo.review.getProfileStats": mainSchema;
	}
}
