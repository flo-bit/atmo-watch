import type {} from '@atcute/lexicons';
import * as v from '@atcute/lexicons/validations';
import type {} from '@atcute/lexicons/ambient';
import * as SocialPopfeedFeedListItem from "../../../social/popfeed/feed/listItem.js";
import * as SocialPopfeedFeedReview from "../../../social/popfeed/feed/review.js";

const _entrySchema = /*#__PURE__*/ v.object(
	{
		"$type": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.literal("watch.atmo.review.listDiary#entry")),
		"did": /*#__PURE__*/ v.didString(),
		"kind": /*#__PURE__*/ v.string<"review" | "watched" | (string & {})>(),
		get "listItem"() {
			return /*#__PURE__*/ v.optional(SocialPopfeedFeedListItem.mainSchema)
		},
		get "review"() {
			return /*#__PURE__*/ v.optional(SocialPopfeedFeedReview.mainSchema)
		},
		/**
		 * For watched items: the person logged the same title on an earlier day.
		 */
		"rewatch": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.boolean()),
		"uri": /*#__PURE__*/ v.resourceUriString(),
		"watchedAt": /*#__PURE__*/ v.datetimeString(),
	}
);
const _mainSchema = /*#__PURE__*/ v.query(
	"watch.atmo.review.listDiary",
	{
		"params": /*#__PURE__*/ v.object(
			{
				"actor": /*#__PURE__*/ v.didString(),
				/**
				 * @maxLength 1000
				 */
				"cursor": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.constrain(
					/*#__PURE__*/ v.string(),
					[/*#__PURE__*/ v.stringLength(0, 1000)]
				)),
				/**
				 * @minimum 1
				 * @maximum 100
				 * @default 50
				 */
				"limit": /*#__PURE__*/ v.optional(
					/*#__PURE__*/ v.constrain(
						/*#__PURE__*/ v.integer(),
						[/*#__PURE__*/ v.integerRange(1, 100)]
					),
					50
				),
			}
		),
		"output": {
			"type": "lex",
			"schema": /*#__PURE__*/ v.object(
				{
					"cursor": /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
					get "entries"() {
						return /*#__PURE__*/ v.array(entrySchema)
					},
				}
			),
		}
	}
);
type entry$schematype = typeof _entrySchema;
type main$schematype = typeof _mainSchema;

export interface entrySchema extends entry$schematype {}

export interface mainSchema extends main$schematype {}
export const entrySchema = _entrySchema as entrySchema;
export const mainSchema = _mainSchema as mainSchema;

export interface Entry extends v.InferInput<typeof entrySchema> {}

export interface $params extends v.InferInput<mainSchema['params']> {}

export interface $output extends v.InferXRPCBodyInput<mainSchema['output']> {}
declare module '@atcute/lexicons/ambient' {
	interface XRPCQueries {
		"watch.atmo.review.listDiary": mainSchema;
	}
}
