import type {} from '@atcute/lexicons';
import * as v from '@atcute/lexicons/validations';
import type {} from '@atcute/lexicons/ambient';
import * as WatchAtmoReviewListRecords from "./listRecords.js";

const _itemSchema = /*#__PURE__*/ v.object(
	{
		"$type": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.literal("watch.atmo.review.listMediaFriends#item")),
		"did": /*#__PURE__*/ v.didString(),
		/**
		 * @minimum 1
		 * @maximum 10
		 */
		"rating": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.constrain(
			/*#__PURE__*/ v.integer(),
			[/*#__PURE__*/ v.integerRange(1, 10)]
		)),
		/**
		 * The person's latest review of the title with text, if any.
		 */
		"reviewUri": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.resourceUriString()),
		"watchedAt": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
	}
);
const _mainSchema = /*#__PURE__*/ v.query(
	"watch.atmo.review.listMediaFriends",
	{
		"params": /*#__PURE__*/ v.object(
			{
				/**
				 * @minLength 1
				 * @maxLength 2500
				 */
				"actors": /*#__PURE__*/ v.constrain(
					/*#__PURE__*/ v.array(/*#__PURE__*/ v.didString()),
					[/*#__PURE__*/ v.arrayLength(1, 2500)]
				),
				"creativeWorkType": /*#__PURE__*/ v.string<"movie" | "tv_show" | (string & {})>(),
				/**
				 * @minimum 1
				 */
				"tmdbId": /*#__PURE__*/ v.constrain(
					/*#__PURE__*/ v.integer(),
					[/*#__PURE__*/ v.integerRange(1)]
				),
			}
		),
		"output": {
			"type": "lex",
			"schema": /*#__PURE__*/ v.object(
				{
					get "items"() {
						return /*#__PURE__*/ v.array(itemSchema)
					},
					get "profiles"() {
						return /*#__PURE__*/ v.array(WatchAtmoReviewListRecords.profileEntrySchema)
					},
				}
			),
		}
	}
);
type item$schematype = typeof _itemSchema;
type main$schematype = typeof _mainSchema;

export interface itemSchema extends item$schematype {}

export interface mainSchema extends main$schematype {}
export const itemSchema = _itemSchema as itemSchema;
export const mainSchema = _mainSchema as mainSchema;

export interface Item extends v.InferInput<typeof itemSchema> {}

export interface $params extends v.InferInput<mainSchema['params']> {}

export interface $output extends v.InferXRPCBodyInput<mainSchema['output']> {}
declare module '@atcute/lexicons/ambient' {
	interface XRPCQueries {
		"watch.atmo.review.listMediaFriends": mainSchema;
	}
}
