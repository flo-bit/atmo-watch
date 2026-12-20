import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { onTestFinished } from 'vitest';
import type { D1DatabaseLike } from '@svelte-atproto/oauth/server/stores/cloudflare';

export const migration = readFileSync(
	new URL('../../../migrations/oauth/0001_oauth_sessions.sql', import.meta.url),
	'utf8'
);

// Disposable D1 primary. The installed SDK runs its actual lease, fencing and grant SQL.
// D1 binds numbered parameters by position and returns every statement's rows from batch.
export function oauthDb(schema = migration) {
	const db = new DatabaseSync(':memory:');
	onTestFinished(() => db.close());
	db.exec(schema);
	type Statement = ReturnType<D1DatabaseLike['prepare']>;
	const execute = new WeakMap<Statement, () => unknown[]>();
	function prepare(sql: string, values: unknown[] = []): Statement {
		const params = Object.fromEntries(values.map((value, i) => [i + 1, value as SQLInputValue]));
		const run = () => db.prepare(sql).all(params);
		const statement: Statement = {
			bind: (...values) => prepare(sql, values),
			all: async <T>() => ({ results: run() as T[] })
		};
		execute.set(statement, run);
		return statement;
	}
	const binding: D1DatabaseLike = {
		prepare,
		async batch<T>(statements: Statement[]) {
			db.exec('BEGIN IMMEDIATE');
			try {
				const rows = statements.map((stmt) => ({ results: execute.get(stmt)!() as T[] }));
				db.exec('COMMIT');
				return rows;
			} catch (error) {
				db.exec('ROLLBACK');
				throw error;
			}
		}
	};
	return binding;
}
