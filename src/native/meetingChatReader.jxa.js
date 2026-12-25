ObjC.import('Cocoa');
ObjC.import('ApplicationServices');

function isTrusted() {
    try {
        return $.AXIsProcessTrusted();
    } catch (e) {
        return false;
    }
}

// Same rules as appKind, isMeetTitle and detectPlatform in MeetingChatReader.swift.
const CHROMIUM_PREFIXES = [
    'com.google.Chrome',
    'com.microsoft.edgemac',
    'com.brave.Browser',
    'company.thebrowser.',
    'com.vivaldi.Vivaldi',
    'com.operasoftware.Opera',
    'org.chromium.Chromium',
];
const CHROMIUM_NAMES = ['google chrome', 'google meet', 'chromium', 'arc', 'dia', 'microsoft edge', 'brave browser', 'vivaldi', 'opera'];

function appKind(appName, bundleId) {
    const name = (appName || '').toLowerCase();
    const id = bundleId || '';
    if (id === 'com.microsoft.teams2' || id === 'com.microsoft.teams' || name.includes('microsoft teams') || name.includes('msteams')) return 'teams';
    if (CHROMIUM_PREFIXES.some(prefix => id.startsWith(prefix)) || CHROMIUM_NAMES.includes(name)) return 'chromium';
    if (id.startsWith('com.apple.Safari') || name === 'safari') return 'safari';
    return null;
}

function isMeetTitle(title) {
    return (
        title.toLowerCase().includes('google meet') ||
        /(^|[^\p{L}\p{N}])Meet\s*($|[-–—|:])/u.test(title) ||
        /[-–—|:]\s*Meet($|[^\p{L}\p{N}])/u.test(title)
    );
}

function detectPlatform(kind, title, docUrl) {
    if (!kind) return null;
    if (kind === 'teams') return 'teams';
    const url = (docUrl || '').toLowerCase();
    if (url.includes('meet.google.com')) return 'meet';
    if (url.includes('teams.microsoft.com') || url.includes('teams.live.com') || url.includes('teams.cloud.microsoft')) return 'teams';
    if (isMeetTitle(title || '')) return 'meet';
    if ((title || '').toLowerCase().includes('microsoft teams')) return 'teams';
    return null;
}

// Chromium builds its accessibility tree only after one of these is set; it is ready about 2 s after the last request.
function enableChromiumAccessibility(proc) {
    for (const name of ['AXManualAccessibility', 'AXEnhancedUserInterface']) {
        try {
            proc.attributes.byName(name).value = true;
        } catch (e) {
            // The app does not know this attribute
        }
    }
}

function safeProp(fn) {
    try {
        const v = fn();
        return v === null || v === undefined ? '' : String(v);
    } catch (e) {
        return '';
    }
}

// Text of the web page in the window. Toolbar and tab text does not count: it is there even when the page is not accessible.
function collectLines(win, maxDepth, maxNodes, deadlineMs) {
    const lines = [];
    let visited = 0;
    let hasWebArea = false;

    function walk(el, depth, inPage) {
        if (depth > maxDepth || visited >= maxNodes || Date.now() > deadlineMs) return;
        visited++;

        const role = safeProp(() => el.role());
        if (role === 'AXWebArea') {
            hasWebArea = true;
            inPage = true;
        }
        if (inPage && (role === 'AXStaticText' || role === 'AXHeading')) {
            const text = (safeProp(() => el.value()) || safeProp(() => el.title()) || safeProp(() => el.description())).trim();
            if (text) {
                lines.push(text);
                return;
            }
        }

        let children = [];
        try {
            children = el.uiElements();
        } catch (e) {
            children = [];
        }
        for (let i = 0; i < children.length; i++) walk(children[i], depth + 1, inPage);
    }

    walk(win, 0, false);
    return { lines, ax: lines.length ? 'ok' : hasWebArea ? 'empty' : 'no-web-area' };
}

function run() {
    if (!isTrusted()) {
        return JSON.stringify({ trusted: false, apps: [], windows: [], messages: [] });
    }

    const systemEvents = Application('System Events');
    const apps = [];
    const windows = [];
    const messages = [];

    let procs = [];
    try {
        procs = systemEvents.applicationProcesses.whose({ backgroundOnly: false })();
    } catch (e) {
        procs = [];
    }

    for (let i = 0; i < procs.length; i++) {
        const proc = procs[i];
        const appName = safeProp(() => proc.name());
        const kind = appKind(
            appName,
            safeProp(() => proc.bundleIdentifier())
        );
        if (!kind) continue;
        let appWindows = [];
        try {
            appWindows = proc.windows();
        } catch (e) {
            appWindows = [];
        }
        apps.push({ name: appName, windowCount: appWindows.length });

        let waitUntil = 0;
        for (let j = 0; j < appWindows.length; j++) {
            const win = appWindows[j];
            const title = safeProp(() => win.title()) || safeProp(() => win.name());
            const docUrl = safeProp(() => win.attributes.byName('AXDocument').value());
            const platform = detectPlatform(kind, title, docUrl);
            if (!platform) continue;

            let page = collectLines(win, 60, 2500, Date.now() + 1500);
            if (!page.lines.length && kind !== 'safari') {
                if (!waitUntil) {
                    enableChromiumAccessibility(proc);
                    waitUntil = Date.now() + 4000;
                }
                while (!page.lines.length && Date.now() < waitUntil) {
                    delay(0.25);
                    page = collectLines(win, 60, 2500, Date.now() + 1500);
                }
            }
            windows.push({ app: appName, title, platform, ax: page.ax, ocr: 'not-needed' });
            if (page.lines.length > 0) {
                messages.push({ sender: '', text: '', time: '', platform, app: appName, title, source: 'ax', lines: page.lines });
            }
        }
    }

    return JSON.stringify({ trusted: true, apps, windows, messages });
}
