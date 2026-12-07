import type { PageServerLoad } from './$types';

// Signed-out visitors see a login prompt; the import itself requires a session server-side.
export const load: PageServerLoad = async ({ setHeaders }) => {
	setHeaders({ 'cache-control': 'private, no-store' });
	return {};
};
