ObjC.import('Cocoa');
ObjC.import('ApplicationServices');

function isTrusted() {
    try {
        return $.AXIsProcessTrusted();
    } catch (e) {
        return false;
    }
}

function detectPlatform(appName, bundleId, title, docUrl) {
    const lowerTitle = (title || '').toLowerCase();
    const lowerUrl = (docUrl || '').toLowerCase();
    const lowerApp = (appName || '').toLowerCase();

    if (
        bundleId === 'com.microsoft.teams2' ||
        bundleId === 'com.microsoft.teams' ||
        lowerApp.includes('microsoft teams') ||
        lowerApp.includes('msteams')
    ) {
        return 'teams';
    }

    const isBrowser =
        bundleId === 'com.google.Chrome' ||
        bundleId === 'com.apple.Safari' ||
        bundleId === 'company.thebrowser.Browser' ||
        bundleId === 'com.microsoft.edgemac' ||
        lowerApp.includes('chrome') ||
        lowerApp.includes('safari') ||
        lowerApp.includes('arc') ||
        lowerApp.includes('edge');

    if (isBrowser) {
        if (
            lowerUrl.includes('meet.google.com') ||
            lowerTitle.includes('meet -') ||
            lowerTitle.includes('google meet') ||
            lowerTitle.includes('white sun meet')
        ) {
            return 'meet';
        }
        if (lowerUrl.includes('teams.microsoft.com') || lowerUrl.includes('teams.live.com') || lowerTitle.includes('microsoft teams')) {
            return 'teams';
        }
    }
    return null;
}

function safeProp(fn) {
    try {
        const v = fn();
        return v === null || v === undefined ? '' : String(v);
    } catch (e) {
        return '';
    }
}

function collectLines(win, maxDepth, maxNodes, deadlineMs) {
    const lines = [];
    let visited = 0;

    function walk(el, depth) {
        if (depth > maxDepth || visited >= maxNodes || Date.now() > deadlineMs) return;
        visited++;

        const role = safeProp(() => el.role());
        const title = safeProp(() => el.title()).trim();
        const value = safeProp(() => el.value()).trim();
        const desc = safeProp(() => el.description()).trim();

        if (role === 'AXStaticText' || role === 'AXTextArea' || role === 'AXHeading') {
            const candidate = value || title || desc;
            if (candidate) lines.push(candidate);
        } else if (desc && (role === 'AXGroup' || role === 'AXList' || role === 'AXRow')) {
            if (desc.length > 1 && desc.length < 500) lines.push(desc);
        }

        let children = [];
        try {
            children = el.uiElements();
        } catch (e) {
            children = [];
        }
        for (let i = 0; i < children.length; i++) {
            if (visited >= maxNodes || Date.now() > deadlineMs) break;
            walk(children[i], depth + 1);
        }
    }

    walk(win, 0);
    return lines;
}

function run() {
    if (!isTrusted()) {
        return JSON.stringify({ trusted: false, windows: [], messages: [] });
    }

    const systemEvents = Application('System Events');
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
        const bundleId = safeProp(() => proc.bundleIdentifier());
        let appWindows = [];
        try {
            appWindows = proc.windows();
        } catch (e) {
            continue;
        }

        for (let j = 0; j < appWindows.length; j++) {
            const win = appWindows[j];
            const title = safeProp(() => win.title()) || safeProp(() => win.name());
            const docUrl = safeProp(() => win.attributes.byName('AXDocument').value());
            const platform = detectPlatform(appName, bundleId, title, docUrl);
            if (!platform) continue;

            windows.push({ app: appName, title, platform });
            const lines = collectLines(win, 25, 2500, Date.now() + 600);
            if (lines.length > 0) {
                messages.push({ sender: '', text: '', time: '', platform, app: appName, lines });
            }
        }
    }

    return JSON.stringify({ trusted: true, windows, messages });
}
