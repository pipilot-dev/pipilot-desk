// When a routine of the always-on agent runs, what it may hold, and what "something changed" means. No IDE in here.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DAY = 86_400_000;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The least time between two runs, and between two looks at a web page, in minutes. */
const LEAST = { every: 10, page: 15 };

const clock = (value, what) => { if (!CLOCK.test(value)) throw new Error(`${what} is a time such as 08:30.`); return value; };
const daysOf = days => {
	if (days === undefined || days === null) return undefined;
	const chosen = [...new Set(Array.isArray(days) ? days : [])].filter(day => Number.isInteger(day) && day >= 0 && day < 7).sort();
	if (!chosen.length) throw new Error('Choose at least one day.');
	return chosen.length === 7 ? undefined : chosen;
};
const minutesOf = (minutes, least) => {
	const count = Math.round(Number(minutes));
	if (!(count >= least)) throw new Error(`It can run every ${least} minutes at most.`);
	return Math.min(count, 7 * 24 * 60);
};
const full = folder => {
	const named = String(folder ?? '').trim().replace(/^~(?=$|[/\\])/, os.homedir());
	if (!path.isAbsolute(named)) throw new Error('Choose the folder to watch.');
	return path.normalize(named);
};

function cleanWhen(when) {
	switch (when?.kind) {
		case 'manual': return { kind: 'manual' };
		case 'daily': return { kind: 'daily', time: clock(when.time, 'The time'), days: daysOf(when.days) };
		case 'every': {
			const window = when.from || when.to ? { from: clock(when.from, 'The start'), to: clock(when.to, 'The end') } : {};
			if (window.from && window.from >= window.to) throw new Error('The end has to be later than the start.');
			return { kind: 'every', minutes: minutesOf(when.minutes, LEAST.every), ...window, days: daysOf(when.days) };
		}
		case 'once': {
			if (Number.isNaN(new Date(when.at).getTime())) throw new Error('Choose the day and time.');
			return { kind: 'once', at: String(when.at) };
		}
		case 'folder': return { kind: 'folder', path: full(when.path) };
		case 'page': {
			let url;
			try { url = new URL(/^[\w+.-]+:\/\//.test(when.url) ? when.url : `https://${when.url}`); } catch {}
			if (!url || !/^https?:$/.test(url.protocol)) throw new Error('That is not the address of a web page.');
			return { kind: 'page', url: url.href, minutes: minutesOf(when.minutes ?? 60, LEAST.page) };
		}
		default: throw new Error('Choose when it runs.');
	}
}

const at = (day, time) => { const [hours, minutes] = time.split(':'); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes).getTime(); };
/** The next `time` of the day after `from`, on one of `days`. */
function nextClock(time, days, from) {
	for (let ahead = 0; ahead <= 8; ahead++) {
		const start = new Date(from);
		const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + ahead);
		if (days && !days.includes(day.getDay())) continue;
		if (at(day, time) > from) return at(day, time);
	}
}
/** When a routine is due next, counted from `from`; none for one that waits for a change or for the person. */
function next(when, from) {
	if (when.kind === 'once') return new Date(when.at).getTime();
	if (when.kind === 'daily') return nextClock(when.time, when.days, from);
	if (when.kind === 'page') return from + when.minutes * 60_000;
	if (when.kind !== 'every') return undefined;
	const wanted = from + when.minutes * 60_000;
	const day = new Date(wanted);
	const open = !when.days || when.days.includes(day.getDay());
	if (!when.from) return open ? wanted : nextClock('00:00', when.days, wanted);
	return open && wanted >= at(day, when.from) && wanted <= at(day, when.to) ? wanted : nextClock(when.from, when.days, wanted);
}

const span = minutes => minutes % 1440 === 0 ? (minutes === 1440 ? 'day' : `${minutes / 1440} days`) : minutes % 60 === 0 ? (minutes === 60 ? 'hour' : `${minutes / 60} hours`) : `${minutes} minutes`;
const dayWords = days => !days ? '' : days.join() === '1,2,3,4,5' ? 'weekdays' : days.join() === '0,6' ? 'weekends' : days.map(day => NAMES[day].slice(0, 3)).join(', ');
function words(when) {
	const days = dayWords(when.days);
	switch (when.kind) {
		case 'daily': return `${days ? days[0].toUpperCase() + days.slice(1) : 'Every day'} at ${when.time}`;
		case 'every': return [`Every ${span(when.minutes)}`, when.from && `${when.from} to ${when.to}`, days].filter(Boolean).join(', ');
		case 'once': return `Once, ${moment(new Date(when.at).getTime())}`;
		case 'folder': return `When ${when.path.replace(os.homedir(), '~')} changes`;
		case 'page': return `When ${new URL(when.url).host} changes`;
		default: return 'When you start it';
	}
}
const time = value => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** "today at 08:30", "tomorrow at 08:30", "Friday at 08:30", "12 Mar at 08:30" */
function moment(value, now = Date.now()) {
	const start = day => new Date(new Date(day).setHours(0, 0, 0, 0)).getTime();
	const away = Math.round((start(value) - start(now)) / DAY);
	const day = away === 0 ? 'today' : away === 1 ? 'tomorrow' : away === -1 ? 'yesterday' : away > 1 && away < 7 ? NAMES[new Date(value).getDay()] : new Date(value).toLocaleDateString([], { day: 'numeric', month: 'short' });
	return `${day} at ${time(value)}`;
}

/** A routine as it is kept, or an error in words for the person. `before`: the one it replaces. */
function cleanRoutine(input, before) {
	const name = String(input.name ?? before?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
	const task = String(input.task ?? before?.task ?? '').trim().slice(0, 20_000);
	if (!name) throw new Error('Give it a name.');
	if (!task) throw new Error('Say what it should do.');
	const apps = (input.apps ?? before?.apps ?? []).map(app => String(app).trim()).filter(app => app && app !== '*screen*').slice(0, 20);
	return { name, task, when: cleanWhen(input.when ?? before?.when), free: (input.free ?? before?.free) === true, apps };
}

/** The files in a folder with their size and time: what is compared to see that something changed. */
async function lookAtFolder(folder) {
	const found = {};
	for (const entry of (await fs.promises.readdir(folder, { withFileTypes: true })).slice(0, 5000)) {
		if (!entry.isFile() || /^\.|\.(crdownload|part|partial|download|tmp)$|^~\$/i.test(entry.name)) continue;
		const { size, mtimeMs } = await fs.promises.stat(path.join(folder, entry.name)).catch(() => ({}));
		if (size !== undefined) found[entry.name] = `${size}-${Math.round(mtimeMs)}`;
	}
	return found;
}
/** What is new or changed, not what went: the agent tidying a folder must not start itself again. */
const folderNews = (before, now) => Object.keys(now).filter(name => before[name] !== now[name]);

/** The words of a web page, one line each. */
async function lookAtPage(url) {
	const response = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { Accept: 'text/html,*/*' } });
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	const text = (await response.text()).slice(0, 3_000_000).replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ').replace(/<\/?(p|div|li|tr|h\d|br|section|article|td|th|ul|ol|table|option|header|footer|title)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
	const letters = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
	return [...new Set(text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => letters[name]).split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 4000);
}
const pageNews = (before, now) => { const known = new Set(before); return now.filter(line => !known.has(line)); };

module.exports = { cleanRoutine, cleanWhen, folderNews, lookAtFolder, lookAtPage, moment, next, pageNews, words };
