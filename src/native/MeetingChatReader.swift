// Reads the chat of open Google Meet and Microsoft Teams windows once and prints JSON for src/utils/chatWatcher.js.
// Run with --self-test for a readable report of what one scan sees (see README, "Meeting chat").
import Cocoa
import ApplicationServices
import Vision

struct ChatMessage: Codable {
    var sender: String
    var text: String
    var time: String
    var platform: String
    var app: String
    var title: String?
    var source: String? // "ax" or "ocr"
    var lines: [String]?
}

struct WindowInfo: Codable {
    var app: String
    var title: String
    var platform: String
    var ax: String // "ok", "empty" (web page without text) or "no-web-area" (Chromium accessibility is off)
    var axLineCount: Int
    var axEnabledNow: Bool // this scan had to switch Chromium accessibility on
    var ocr: String // "not-needed", "ok", "empty", "no-permission", "window-not-found" or "capture-failed"
}

struct AppInfo: Codable {
    var name: String
    var bundleId: String
    var chromium: Bool
    var windowCount: Int
}

struct ReaderOutput: Codable {
    var trusted: Bool
    var screenRecording: Bool
    var apps: [AppInfo]
    var windows: [WindowInfo]
    var messages: [ChatMessage]
}

struct ParsedMessage: Codable {
    var sender: String
    var time: String
    var text: String
}

struct SelfTestReport: Codable {
    var hint: String
    var scan: ReaderOutput
    var parsedMessages: [ParsedMessage]
}

// MARK: - Which apps and windows are meetings

// Prefixes, so beta channels and installed web apps ("com.google.Chrome.app.xyz") match too.
let chromiumBrowserPrefixes = [
    "com.google.Chrome",
    "com.microsoft.edgemac",
    "com.brave.Browser",
    "company.thebrowser.", // Arc and Dia
    "com.vivaldi.Vivaldi",
    "com.operasoftware.Opera",
    "org.chromium.Chromium",
]
let chromiumBrowserNames: Set<String> = ["google chrome", "google meet", "chromium", "arc", "dia", "microsoft edge", "brave browser", "vivaldi", "opera"]
let teamsBundleIds: Set<String> = ["com.microsoft.teams2", "com.microsoft.teams"]

enum AppKind {
    case chromiumBrowser
    case safari
    case teams // Electron (classic) or an Edge web view (new Teams): Chromium in both cases

    var isChromium: Bool { return self != .safari }
}

func appKind(name: String, bundleId: String) -> AppKind? {
    let lowerName = name.lowercased()
    if teamsBundleIds.contains(bundleId) || lowerName.contains("microsoft teams") || lowerName.contains("msteams") { return .teams }
    if chromiumBrowserPrefixes.contains(where: { bundleId.hasPrefix($0) }) || chromiumBrowserNames.contains(lowerName) { return .chromiumBrowser }
    if bundleId.hasPrefix("com.apple.Safari") || lowerName == "safari" { return .safari }
    return nil
}

func matches(_ text: String, _ pattern: String) -> Bool {
    return text.range(of: pattern, options: .regularExpression) != nil
}

// "Meet - abc-defg-hij", "Meet – Weekly sync", "Weekly sync - Google Meet", "Whitsun Meet - mock chat test", or just "Meet".
// "Meet" is case-sensitive and must stand next to a separator, so "Nice to meet you" is not a meeting.
func isMeetTitle(_ title: String) -> Bool {
    return title.lowercased().contains("google meet")
        || matches(title, "(^|[^\\p{L}\\p{N}])Meet\\s*($|[-–—|:])")
        || matches(title, "[-–—|:]\\s*Meet($|[^\\p{L}\\p{N}])")
}

func detectPlatform(kind: AppKind, title: String, url: String) -> String? {
    if kind == .teams { return "teams" }
    let lowerUrl = url.lowercased()
    if lowerUrl.contains("meet.google.com") { return "meet" }
    if lowerUrl.contains("teams.microsoft.com") || lowerUrl.contains("teams.live.com") || lowerUrl.contains("teams.cloud.microsoft") { return "teams" }
    if isMeetTitle(title) { return "meet" }
    if title.lowercased().contains("microsoft teams") { return "teams" }
    return nil
}

// MARK: - Accessibility helpers

func axAttribute(_ element: AXUIElement, _ attr: String) -> AnyObject? {
    var value: AnyObject?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    return err == .success ? value : nil
}

func axString(_ element: AXUIElement, _ attr: String) -> String {
    return ((axAttribute(element, attr) as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
}

func axURL(_ element: AXUIElement, _ attr: String) -> String {
    guard let value = axAttribute(element, attr) else { return "" }
    if let url = value as? URL { return url.absoluteString }
    return (value as? String) ?? ""
}

func axChildren(_ element: AXUIElement) -> [AXUIElement] {
    return (axAttribute(element, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []
}

func axFrame(_ element: AXUIElement) -> CGRect? {
    guard let position = axAttribute(element, kAXPositionAttribute as String),
          let size = axAttribute(element, kAXSizeAttribute as String),
          CFGetTypeID(position) == AXValueGetTypeID(),
          CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var origin = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
    return CGRect(origin: origin, size: extent)
}

func axWindows(_ appElement: AXUIElement) -> [AXUIElement] {
    if let list = axAttribute(appElement, kAXWindowsAttribute as String) as? [AXUIElement], !list.isEmpty { return list }
    // AXWindows can be empty while the app still reports its main or focused window, e.g. for a full-screen window.
    for attr in [kAXMainWindowAttribute as String, kAXFocusedWindowAttribute as String] {
        if let window = axAttribute(appElement, attr), CFGetTypeID(window) == AXUIElementGetTypeID() {
            return [window as! AXUIElement]
        }
    }
    return []
}

// Breadth-first, so a page is found before the walk gets lost in a deep toolbar or tab strip.
func findWebAreas(in window: AXUIElement, maxNodes: Int = 2500, timeoutSec: Double = 1.0) -> [AXUIElement] {
    var found: [AXUIElement] = []
    var queue: [AXUIElement] = [window]
    var next = 0
    let deadline = Date().addingTimeInterval(timeoutSec)
    while next < queue.count && next < maxNodes && Date() < deadline {
        let element = queue[next]
        next += 1
        if axString(element, kAXRoleAttribute as String) == "AXWebArea" {
            found.append(element)
        } else {
            queue.append(contentsOf: axChildren(element))
        }
    }
    return found
}

let chatContainerNames: Set<String> = ["chat messages", "in-call messages", "meeting chat"]

struct PageText {
    var all: [String] = []
    var chat: [String] = [] // only what is inside the list or group that is labelled as the chat
}

func collectText(from root: AXUIElement, maxDepth: Int = 80, maxNodes: Int = 6000, timeoutSec: Double = 1.5) -> PageText {
    var result = PageText()
    var visited = 0
    let deadline = Date().addingTimeInterval(timeoutSec)

    func walk(_ element: AXUIElement, _ depth: Int, _ insideChat: Bool) {
        if depth > maxDepth || visited >= maxNodes || Date() > deadline { return }
        visited += 1

        let role = axString(element, kAXRoleAttribute as String)
        if role == (kAXStaticTextRole as String) || role == "AXHeading" {
            var text = axString(element, kAXValueAttribute as String)
            if text.isEmpty { text = axString(element, kAXTitleAttribute as String) }
            if text.isEmpty { text = axString(element, kAXDescriptionAttribute as String) }
            if !text.isEmpty {
                result.all.append(text)
                if insideChat { result.chat.append(text) }
                return // the children only repeat the same text
            }
        }

        var inside = insideChat
        if !inside && (role == "AXList" || role == "AXGroup") {
            let label = axString(element, kAXDescriptionAttribute as String)
            let name = label.isEmpty ? axString(element, kAXTitleAttribute as String) : label
            inside = chatContainerNames.contains(name.lowercased())
        }
        for child in axChildren(element) {
            walk(child, depth + 1, inside)
        }
    }

    walk(root, 0, false)
    return result
}

struct AXScan {
    var status: String
    var lines: [String]
}

func scanAX(window: AXUIElement) -> AXScan {
    let areas = findWebAreas(in: window)
    if areas.isEmpty { return AXScan(status: "no-web-area", lines: []) }
    var page = PageText()
    for area in areas {
        let text = collectText(from: area)
        page.all.append(contentsOf: text.all)
        page.chat.append(contentsOf: text.chat)
    }
    if page.all.isEmpty { return AXScan(status: "empty", lines: []) }
    return AXScan(status: "ok", lines: page.chat.isEmpty ? page.all : page.chat)
}

// Chromium builds its accessibility tree only for an assistive app. Chrome-based browsers listen for AXEnhancedUserInterface,
// Electron for AXManualAccessibility; an app that does not know one of them returns an error, which is fine.
// Chrome acts about 2 s after the last request, so this must be set once and then waited for, never set again in a loop.
func enableChromiumAccessibility(_ appElement: AXUIElement) {
    _ = AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    _ = AXUIElementSetAttributeValue(appElement, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
}

let accessibilityWaitSec = 4.0

// MARK: - Window server and OCR

struct ServerWindow {
    var id: CGWindowID
    var title: String // empty without Screen Recording permission
    var bounds: CGRect
}

func serverWindows(pid: pid_t) -> [ServerWindow] {
    let options: CGWindowListOption = [.optionAll, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return [] }
    var result: [ServerWindow] = []
    for info in list {
        guard let owner = info[kCGWindowOwnerPID as String] as? Int, owner == Int(pid),
              let number = info[kCGWindowNumber as String] as? Int,
              let layer = info[kCGWindowLayer as String] as? Int, layer == 0,
              let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: boundsDict as CFDictionary),
              bounds.width > 200, bounds.height > 200 else { continue }
        result.append(ServerWindow(id: CGWindowID(number), title: (info[kCGWindowName as String] as? String) ?? "", bounds: bounds))
    }
    return result
}

// The accessibility title carries a suffix ("... - Google Chrome - Profile") that the window server title may lack,
// so the position decides first and the title only needs to share its beginning.
func findServerWindow(pid: pid_t, title: String, frame: CGRect?) -> ServerWindow? {
    let candidates = serverWindows(pid: pid)
    let sameTitle = candidates.filter { !$0.title.isEmpty && (title.hasPrefix($0.title) || $0.title.hasPrefix(title)) }
    if let frame = frame {
        let samePlace: (ServerWindow) -> Bool = { window in
            return abs(window.bounds.minX - frame.minX) < 3 && abs(window.bounds.minY - frame.minY) < 3
                && abs(window.bounds.width - frame.width) < 3 && abs(window.bounds.height - frame.height) < 3
        }
        if let exact = sameTitle.first(where: samePlace) ?? candidates.first(where: samePlace) { return exact }
    }
    return sameTitle.first
}

struct OCRScan {
    var status: String
    var lines: [String]
}

struct TextBox {
    var text: String
    var box: CGRect // normalised, origin bottom left
}

// Top to bottom, and left to right within a row.
func readingOrder(_ boxes: [TextBox]) -> [String] {
    var rows: [[TextBox]] = []
    for item in boxes.sorted(by: { $0.box.midY > $1.box.midY }) {
        if let first = rows.last?.first, abs(first.box.midY - item.box.midY) < first.box.height * 0.5 {
            rows[rows.count - 1].append(item)
        } else {
            rows.append([item])
        }
    }
    return rows.flatMap { row in row.sorted(by: { $0.box.minX < $1.box.minX }).map { $0.text } }
}

let clockPattern = "\\b([01]?[0-9]|2[0-3])[:.][0-5][0-9]\\b"

func ocrWindow(id: CGWindowID) -> OCRScan {
    let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent("discussant-chat-\(UUID().uuidString).png")
    defer { try? FileManager.default.removeItem(at: tmpURL) }

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    proc.arguments = ["-x", "-o", "-l", "\(id)", tmpURL.path]
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    do {
        try proc.run()
    } catch {
        return OCRScan(status: "capture-failed", lines: [])
    }
    let deadline = Date().addingTimeInterval(2.0)
    while proc.isRunning && Date() < deadline {
        Thread.sleep(forTimeInterval: 0.02)
    }
    if proc.isRunning {
        proc.terminate()
        return OCRScan(status: "capture-failed", lines: [])
    }
    guard proc.terminationStatus == 0, FileManager.default.fileExists(atPath: tmpURL.path) else {
        return OCRScan(status: "capture-failed", lines: [])
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate // .fast reads the same line differently from scan to scan
    request.usesLanguageCorrection = false
    do {
        try VNImageRequestHandler(url: tmpURL, options: [:]).perform([request])
    } catch {
        return OCRScan(status: "capture-failed", lines: [])
    }

    var boxes: [TextBox] = []
    for observation in request.results ?? [] {
        guard let top = observation.topCandidates(1).first else { continue }
        let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { boxes.append(TextBox(text: text, box: observation.boundingBox)) }
    }
    // The chat panel is on the right in Meet and Teams. Use only that side when it holds message times.
    let right = boxes.filter { $0.box.minX >= 0.55 }
    let lines = readingOrder(right.contains(where: { matches($0.text, clockPattern) }) ? right : boxes)
    return OCRScan(status: lines.isEmpty ? "empty" : "ok", lines: lines)
}

// MARK: - One scan

func scan() -> ReaderOutput {
    let screenRecording = CGPreflightScreenCaptureAccess()
    var output = ReaderOutput(trusted: AXIsProcessTrusted(), screenRecording: screenRecording, apps: [], windows: [], messages: [])
    guard output.trusted else { return output }

    // A hung app must not use up the whole scan: the default is 6 s per call.
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.0)

    func add(app: String, title: String, platform: String, ax: AXScan, enabledNow: Bool, ocr: OCRScan) {
        output.windows.append(WindowInfo(app: app, title: title, platform: platform, ax: ax.status, axLineCount: ax.lines.count,
                                         axEnabledNow: enabledNow, ocr: ocr.status))
        let lines = ax.lines.isEmpty ? ocr.lines : ax.lines
        if lines.isEmpty { return }
        output.messages.append(ChatMessage(sender: "", text: "", time: "", platform: platform, app: app, title: title,
                                           source: ax.lines.isEmpty ? "ocr" : "ax", lines: lines))
    }

    for app in NSWorkspace.shared.runningApplications {
        guard app.activationPolicy == .regular else { continue }
        let bundleId = app.bundleIdentifier ?? ""
        let appName = app.localizedName ?? bundleId
        guard let kind = appKind(name: appName, bundleId: bundleId) else { continue }
        let pid = app.processIdentifier
        let appElement = AXUIElementCreateApplication(pid)
        let windows = axWindows(appElement)
        output.apps.append(AppInfo(name: appName, bundleId: bundleId, chromium: kind.isChromium, windowCount: windows.count))

        var requested = false
        var waitUntil = Date()
        var matchedAny = false
        let titles = windows.map { axString($0, kAXTitleAttribute as String) }
        var platforms = zip(windows, titles).map { window, title in
            return detectPlatform(kind: kind, title: title, url: axURL(window, kAXDocumentAttribute as String))
        }
        if platforms.allSatisfy({ $0 == nil }) {
            // No title says anything about a meeting: ask the pages themselves for their address.
            platforms = windows.map { window in
                for area in findWebAreas(in: window, maxNodes: 400, timeoutSec: 0.3) {
                    if let platform = detectPlatform(kind: kind, title: "", url: axURL(area, "AXURL")) { return platform }
                }
                return nil
            }
        }
        for (index, window) in windows.enumerated() {
            guard let found = platforms[index] else { continue }
            let title = titles[index]
            matchedAny = true

            var ax = scanAX(window: window)
            if ax.lines.isEmpty && kind.isChromium {
                if !requested {
                    enableChromiumAccessibility(appElement)
                    requested = true
                    waitUntil = Date().addingTimeInterval(accessibilityWaitSec)
                }
                while ax.lines.isEmpty && Date() < waitUntil {
                    Thread.sleep(forTimeInterval: 0.25)
                    ax = scanAX(window: window)
                }
            }

            var ocr = OCRScan(status: "not-needed", lines: [])
            if ax.lines.isEmpty {
                if !screenRecording {
                    ocr.status = "no-permission"
                } else if let target = findServerWindow(pid: pid, title: title, frame: axFrame(window)) {
                    ocr = ocrWindow(id: target.id)
                } else {
                    ocr.status = "window-not-found"
                }
            }
            add(app: appName, title: title, platform: found, ax: ax, enabledNow: requested, ocr: ocr)
        }

        // Accessibility lists only windows of the current Space. The window server knows the others, with Screen Recording permission.
        if !matchedAny && kind != .teams && screenRecording {
            for window in serverWindows(pid: pid) {
                guard let platform = detectPlatform(kind: kind, title: window.title, url: "") else { continue }
                add(app: appName, title: window.title, platform: platform, ax: AXScan(status: "no-web-area", lines: []), enabledNow: false,
                    ocr: ocrWindow(id: window.id))
            }
        }
    }
    return output
}

// MARK: - Output

// Self-test preview only: "sender, time, text ..." in reading order. The app itself parses the lines in src/utils/chatParser.js.
func previewMessages(_ lines: [String]) -> [ParsedMessage] {
    let timeOnly = "^" + clockPattern + "(\\s?[AaPp]\\.?[Mm]\\.?)?$"
    var result: [ParsedMessage] = []
    var sender = ""
    var time = ""
    for (index, line) in lines.enumerated() {
        if matches(line, timeOnly) {
            time = line
        } else if index + 1 < lines.count && matches(lines[index + 1], timeOnly) {
            sender = line
        } else if !sender.isEmpty {
            result.append(ParsedMessage(sender: sender, time: time, text: line))
        }
    }
    return result
}

func selfTestHint(_ output: ReaderOutput) -> String {
    if !output.trusted {
        return "Accessibility permission is missing for the app that started this test (for example Terminal): System Settings > Privacy & Security > Accessibility."
    }
    if output.windows.isEmpty {
        return "No Meet or Teams window found. The meeting must be the selected tab of a window on the current Space."
    }
    if output.messages.isEmpty {
        return output.screenRecording
            ? "A meeting window was found, but neither accessibility nor OCR gave any text."
            : "A meeting window was found without accessible text, and OCR needs Screen Recording permission."
    }
    return "The meeting window was read. If parsedMessages is empty, open the chat panel."
}

func printJSON<T: Encodable>(_ value: T, pretty: Bool = false) -> Bool {
    let encoder = JSONEncoder()
    if pretty { encoder.outputFormatting = [.prettyPrinted, .sortedKeys] }
    guard let data = try? encoder.encode(value), let text = String(data: data, encoding: .utf8) else {
        FileHandle.standardError.write("MeetingChatReader: could not encode the result\n".data(using: .utf8)!)
        return false
    }
    print(text)
    return true
}

let output = scan()
if CommandLine.arguments.contains("--self-test") {
    let parsed = output.messages.flatMap { previewMessages($0.lines ?? []) }
    exit(printJSON(SelfTestReport(hint: selfTestHint(output), scan: output, parsedMessages: parsed), pretty: true) ? 0 : 1)
}
exit(printJSON(output) ? 0 : 1)
