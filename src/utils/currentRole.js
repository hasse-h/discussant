// Works out from the dated roles in My Facts (CV text) which job is the current one today. A CV that already lists the
// next job still says "present" for the old one, so the model cannot be left to guess from the text alone.

const TIME_ZONE = 'Europe/Helsinki';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH =
    '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
// Each at the start of the text, most specific first: [pattern, groups -> [year, month, day]]
const DATES = [
    [new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\s+(\\d{4})\\b`, 'i'), m => [m[3], monthOf(m[2]), m[1]]],
    [new RegExp(`^${MONTH}\\s+(\\d{4})\\b`, 'i'), m => [m[2], monthOf(m[1])]],
    [/^(\d{1,2})\.(\d{1,2})\.(\d{4})\b/, m => [m[3], m[2], m[1]]],
    [/^(\d{1,2})[/.](\d{4})\b/, m => [m[2], m[1]]],
    [/^(\d{4})-(\d{2})(?:-(\d{2}))?(?!\d)/, m => [m[1], m[2], m[3]]],
    [/^(\d{4})\b/, m => [m[1]]],
];
const SINCE = /^(?:from|since|starting)\s+/i;
const DASH = /^\s*(?:[-–—]|to\b|until\b)\s*/i;
const OPEN_END = /^(?:present|now|current|today|ongoing)\b/i;
const ONWARDS = /^\s*onwards?\b/i;

// Roles held beside a job. They count as the current role only when no job does.
const SIDE_ROLE = /\b(co-?founder|founder|board|chair(man|woman|person)?|trustee|volunteer|mentor|part-time)\b/i;
const OTHER_SECTION =
    /^(education|studies|certifications?|certificates|courses|training|publications|presentations|talks|awards|languages|(\w+ )*projects?( experience)?|(technical |key )?skills)\s*:?$/i;
const WORK_SECTION = /^((work|professional|employment|relevant) (experience|history)|experience|employment|career)\s*:?$/i;
const MAX_HEADING_CHARS = 160;
const MAX_DATES_CHARS = 220;

const monthOf = name => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
const tidy = line =>
    line
        .replace(/^\s*(?:#{1,6}|[-*•])\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/\s+/g, ' ')
        .trim();

// { first, last, rest }: the first and last day the date can mean ("June 2026" is a whole month), as YYYY-MM-DD.
function readDate(text) {
    for (const [pattern, parts] of DATES) {
        const m = pattern.exec(text);
        if (!m) continue;
        const [year, month, day] = parts(m).map(Number);
        const iso = (mo, d) => new Date(Date.UTC(year, mo - 1, d)).toISOString().slice(0, 10);
        if (month !== undefined && !(month >= 1 && month <= 12)) continue;
        if (day && iso(month, day).slice(8) !== String(day).padStart(2, '0')) continue; // 31 June
        return {
            first: iso(month || 1, day || 1),
            last: day ? iso(month, day) : month ? iso(month + 1, 0) : iso(12, 31),
            rest: text.slice(m[0].length),
        };
    }
    return null;
}

// A line that starts with a date range -> { start, end } (end null while it goes on), otherwise null.
function parseDateRange(line) {
    const text = line.replace(/^[\s([]+/, '');
    const since = SINCE.test(text);
    const from = readDate(text.replace(SINCE, ''));
    if (!from) return null;
    const open = { start: from.first, end: null };
    if (since || ONWARDS.test(from.rest)) return open;
    const dash = DASH.exec(from.rest);
    if (!dash) return null;
    const after = from.rest.slice(dash[0].length);
    if (!after || OPEN_END.test(after)) return open;
    const to = readDate(after);
    return to && to.last >= from.first ? { start: from.first, end: to.last } : null;
}

// Role headings directly followed by a date line -> [{ role, dates, start, end, side }]
function parseRoles(text) {
    const roles = [];
    let heading = '';
    let work = true;
    for (const line of String(text || '')
        .split('\n')
        .map(tidy)
        .filter(Boolean)) {
        const range = parseDateRange(line);
        if (range && heading && work) {
            roles.push({ role: heading, dates: clip(line, MAX_DATES_CHARS), ...range, side: SIDE_ROLE.test(heading) });
        } else if (WORK_SECTION.test(line)) work = true;
        else if (OTHER_SECTION.test(line)) work = false;
        heading = range || line.length > MAX_HEADING_CHARS ? '' : line;
    }
    return roles;
}

const localDate = now => new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE }).format(now); // YYYY-MM-DD

// texts: the CV and other My Facts texts. today: YYYY-MM-DD. null when they hold no dated roles.
function resolveRoles(texts, today) {
    const byKey = new Map();
    for (const role of texts.flatMap(parseRoles)) {
        const key = `${role.role.toLowerCase()}|${role.start}`;
        if (!byKey.get(key)?.end) byKey.set(key, role); // of two CV versions, the one that knows the end date
    }
    if (!byKey.size) return null;
    const roles = [...byKey.values()].sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0)); // newest first
    const isRunning = r => r.start <= today && (!r.end || r.end >= today);
    const jobs = roles.filter(r => !r.side);
    const running = roles.filter(isRunning);
    // The job that started last: an older one marked "present" was written before the newer one began.
    const current = running.find(r => !r.side) || running[0] || null;
    return {
        current,
        upcoming: jobs.filter(r => r.start > today).at(-1) || null,
        previous: jobs.find(r => r !== current && r.start <= today) || null,
        side: running.filter(r => r.side && r !== current),
    };
}

// The instruction that goes next to <my_facts>, or '' when no dated roles are found.
function currentRoleNote(texts, now = new Date()) {
    const today = localDate(now);
    const found = resolveRoles(texts, today);
    if (!found) return '';
    const { current, upcoming, previous, side } = found;
    return [
        `Current role: today is ${today}. The lines below are worked out from the dated roles in My Facts. For any question about the user's current role, job or employer, follow them, even where another text says "present" or an earlier suggested answer says otherwise.`,
        current ? `- Current role today: ${current.role} (${current.dates})` : '- No dated role in My Facts is current today.',
        upcoming && `- Upcoming role, not started yet, never call it current: ${upcoming.role} (${upcoming.dates})`,
        previous && `- Previous role, no longer current: ${previous.role} (from ${previous.start})`,
        side.length && `- Side roles, not the main job: ${side.map(r => r.role).join('; ')}`,
    ]
        .filter(Boolean)
        .join('\n');
}

module.exports = { parseDateRange, parseRoles, resolveRoles, currentRoleNote };
