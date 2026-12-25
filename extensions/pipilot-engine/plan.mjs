// What is left of the person's plan today, from the rows the server charges against. For display only: the server
// enforces the plan, so a failed read never stops a prompt. The limits mirror pipilot's src/billing-plans.ts.
import { API_ROOT, SUPABASE_ANON_KEY, SUPABASE_URL } from '@pipilot/cli/dist/config.js';

const LABEL = { cadet: 'Cadet', solo: 'Solo', pilot: 'Pilot', captain: 'Captain', squadron: 'Business', command: 'Command' };
const PREMIUM = { cadet: 2, solo: 12, pilot: 25, captain: 80, squadron: 60, command: -1 };
const STANDARD = { cadet: 3, solo: -1, pilot: -1, captain: -1, squadron: -1, command: -1 };

async function call(url, session, init = {}) {
	const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000), headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' } });
	return response.ok ? response.json() : null;
}

export async function usage(session) {
	try {
		const [counts, billing] = await Promise.all([
			call(`${SUPABASE_URL}/rest/v1/rpc/prompt_quota_get`, session, { method: 'POST', body: '{}' }),
			call(`${API_ROOT}/api/cloud/billing`, session, { method: 'POST', body: '{"act":"effective"}' }).catch(() => null),
		]);
		if (!counts || counts.error) return null;
		const id = billing?.plan === 'navigator' ? 'solo' : billing?.plan;
		return {
			// Unknown stays unknown: no limit is shown rather than a wrong one.
			plan: LABEL[id], premiumUsed: Number(counts.pilot_used ?? 0), standardUsed: Number(counts.lite_used ?? 0),
			premiumLimit: PREMIUM[id], standardLimit: STANDARD[id],
		};
	} catch { return null; }
}
