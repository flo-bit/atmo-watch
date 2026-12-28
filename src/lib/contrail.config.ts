import {
	getDialect,
	recordsTableName,
	visibleRecordSql,
	type ContrailConfig
} from '@atmo-dev/contrail';
import { atmo } from '@atmo-dev/reporting';
import { communityPresenceResponse } from './server/contrail/community-presence';
import { diaryResponse } from './server/contrail/diary';
import { viewerLikesResponse } from './server/contrail/likes';
import {
	activityResponse,
	mediaFriendsResponse,
	writtenByActorsSource
} from './server/contrail/friends';
import {
	profileFilmsResponse,
	profileStatsResponse,
	profileLikedResponse,
	profileWatchlistResponse
} from './server/contrail/profile';
import { ratingSummaryResponse, topRatedResponse } from './server/contrail/ratings';

type RandomVideoRow = {
	uri: string;
	did: string;
	rkey: string;
	cid: string;
	record: string;
	time_us: number;
};

export const config: ContrailConfig = {
	namespace: 'watch.atmo',
	// Trust only the team's public actions. Never expose an inbox or report RPC on this AppView.
	moderation: { moderators: [atmo.group], reports: false },
	profiles: [
		{ collection: 'app.bsky.actor.profile', shortName: 'profile' },
		{ collection: 'social.popfeed.actor.profile', shortName: 'popfeedProfile' }
	],
	jetstreams: ['https://jetstream.us-east.bsky.network'],
	orderedSource: {
		source: 'jetstream',
		epoch: 'api-atmo-watch-primary-jetstream-v2-2026-10-26'
	},
	notify: true,
	maintenance: { optimize: true },
	collections: {
		video: {
			collection: 'watch.atmo.alpha.video',
			validate: true,
			queryable: {
				youtubeId: {},
				videoType: {},
				creativeWorkType: {},
				'identifiers.tmdbId': {},
				'identifiers.tmdbTvSeriesId': {},
				'identifiers.seasonNumber': {},
				'identifiers.episodeNumber': {},
				createdAt: { type: 'range' }
			},
			queries: {
				listRandomRecords: async (db, params) => {
					const rawLimit = params.get('limit');
					const limit = rawLimit === null ? 24 : Number(rawLimit);
					if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
						return Response.json(
							{ error: 'InvalidRequest', message: 'limit must be an integer from 1 to 200' },
							{ status: 400 }
						);
					}

					const result = await db
						.prepare(
							`SELECT uri, did, rkey, cid, record, time_us
							 FROM ${recordsTableName('video')} v
							 WHERE ${visibleRecordSql('v')} AND cid IS NOT NULL
							   AND record IS NOT NULL
							   AND json_extract(record, '$.videoType') = 'scene'
							 ORDER BY RANDOM()
							 LIMIT ?`
						)
						.bind(limit)
						.all<RandomVideoRow>();
					const records = result.results.flatMap((row) => {
						try {
							return [
								{
									uri: row.uri,
									cid: row.cid,
									value: JSON.parse(row.record),
									did: row.did,
									collection: 'watch.atmo.alpha.video',
									rkey: row.rkey,
									time_us: row.time_us
								}
							];
						} catch {
							return [];
						}
					});

					return Response.json({ records });
				}
			}
		},
		review: {
			collection: 'social.popfeed.feed.review',
			queryable: {
				creativeWorkType: {},
				'identifiers.tmdbId': {}
			},
			pipelineQueries: {
				listWrittenRecords: async (db) => {
					const text = getDialect(db).jsonExtract('r.record', 'text');
					const whitespace =
						'CHAR(9, 10, 11, 12, 13, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)';
					return { conditions: [`TRIM(COALESCE(${text}, ''), ${whitespace}) <> ''`] };
				},
				listWrittenByActors: writtenByActorsSource
			},
			queries: {
				getCommunityPresence: communityPresenceResponse,
				getProfileFilms: profileFilmsResponse,
				getProfileStats: profileStatsResponse,
				getTopRated: (db) => topRatedResponse(db),
				getRatingSummary: ratingSummaryResponse,
				listDiary: diaryResponse,
				listActivity: activityResponse,
				listMediaFriends: mediaFriendsResponse
			},
			relations: {
				likes: {
					collection: 'like',
					field: 'subjectUri',
					countDistinct: 'did'
				},
				comments: {
					collection: 'comment',
					field: 'subjectUri'
				}
			}
		},
		like: {
			collection: 'social.popfeed.feed.like',
			queryable: {
				subjectUri: {},
				subjectType: {}
			},
			queries: {
				getViewerLikes: viewerLikesResponse
			}
		},
		list: {
			collection: 'social.popfeed.feed.list',
			queryable: {
				listType: {},
				createdAt: { type: 'range' }
			},
			relations: {
				// Matched by `listUri` alone, so other accounts' items would count:
				// `server/contrail/list-owner.ts` keeps only the owner's items, and
				// relies on this relation having no `groupBy` and on no `labels`.
				items: {
					collection: 'listItem',
					field: 'listUri'
				},
				likes: {
					collection: 'like',
					field: 'subjectUri',
					countDistinct: 'did'
				},
				comments: {
					collection: 'comment',
					field: 'subjectUri'
				}
			}
		},
		listItem: {
			collection: 'social.popfeed.feed.listItem',
			queryable: {
				listUri: {},
				listType: {},
				creativeWorkType: {},
				'identifiers.tmdbId': {},
				'identifiers.tmdbTvSeriesId': {},
				status: {},
				addedAt: { type: 'range' }
			},
			queries: {
				getProfileWatchlist: profileWatchlistResponse,
				getProfileLiked: profileLikedResponse
			},
			references: {
				list: {
					collection: 'list',
					field: 'listUri'
				}
			}
		},
		comment: {
			collection: 'social.popfeed.feed.comment',
			queryable: {
				subjectUri: {},
				rootUri: {},
				subjectType: {}
			}
		}
	}
};
