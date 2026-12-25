import Cocoa
import ApplicationServices
import Vision

struct ChatMessage: Codable {
    var sender: String
    var text: String
    var time: String
    var platform: String
    var app: String
    var lines: [String]?
}

struct WindowInfo: Codable {
    var app: String
    var title: String
    var platform: String
}

struct ReaderOutput: Codable {
    var trusted: Bool
    var windows: [WindowInfo]
    var messages: [ChatMessage]
}

let browserBundleIds: Set<String> = [
    "com.google.Chrome",
    "com.apple.Safari",
    "company.thebrowser.Browser",
    "com.microsoft.edgemac"
]

let teamsBundleIds: Set<String> = [
    "com.microsoft.teams2",
    "com.microsoft.teams"
]

func axAttribute(_ element: AXUIElement, _ attr: String) -> AnyObject? {
    var value: AnyObject?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    return err == .success ? value : nil
}

func axString(_ element: AXUIElement, _ attr: String) -> String {
    return (axAttribute(element, attr) as? String) ?? ""
}

func axChildren(_ element: AXUIElement) -> [AXUIElement] {
    return (axAttribute(element, kAXChildrenAttribute as String) as? [AXUIElement]) ?? []
}

func detectPlatform(appName: String, bundleId: String, title: String, docUrl: String) -> String? {
    let lowerTitle = title.lowercased()
    let lowerUrl = docUrl.lowercased()
    let lowerApp = appName.lowercased()

    if teamsBundleIds.contains(bundleId) || lowerApp.contains("microsoft teams") || lowerApp.contains("msteams") {
        return "teams"
    }

    if browserBundleIds.contains(bundleId) || lowerApp.contains("chrome") || lowerApp.contains("safari") || lowerApp.contains("arc") || lowerApp.contains("edge") {
        if lowerUrl.contains("meet.google.com") || lowerTitle.contains("meet -") || lowerTitle.contains("google meet") || lowerTitle.contains("white sun meet") {
            return "meet"
        }
        if lowerUrl.contains("teams.microsoft.com") || lowerUrl.contains("teams.live.com") || lowerTitle.contains("microsoft teams") {
            return "teams"
        }
    }
    return nil
}

func collectAXLines(from root: AXUIElement, maxDepth: Int = 25, maxNodes: Int = 2500, timeoutSec: Double = 0.6) -> [String] {
    var lines: [String] = []
    var visited = 0
    let deadline = Date().addingTimeInterval(timeoutSec)

    func walk(_ el: AXUIElement, _ depth: Int) {
        if depth > maxDepth || visited >= maxNodes || Date() > deadline { return }
        visited += 1

        let role = axString(el, kAXRoleAttribute as String)
        let title = axString(el, kAXTitleAttribute as String).trimmingCharacters(in: .whitespacesAndNewlines)
        let value = axString(el, kAXValueAttribute as String).trimmingCharacters(in: .whitespacesAndNewlines)
        let desc = axString(el, kAXDescriptionAttribute as String).trimmingCharacters(in: .whitespacesAndNewlines)

        if role == (kAXStaticTextRole as String) || role == "AXTextArea" || role == "AXHeading" {
            let candidate = !value.isEmpty ? value : (!title.isEmpty ? title : desc)
            if !candidate.isEmpty {
                lines.append(candidate)
            }
        } else if !desc.isEmpty && (role == "AXGroup" || role == "AXList" || role == "AXRow") {
            if desc.count > 1 && desc.count < 500 {
                lines.append(desc)
            }
        }

        for child in axChildren(el) {
            if visited >= maxNodes || Date() > deadline { break }
            walk(child, depth + 1)
        }
    }

    walk(root, 0)
    return lines
}

func ocrRightChatRegion(pid: pid_t, windowTitle: String) -> [String] {
    guard let windowList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    var targetBounds: CGRect?
    var targetWindowId: CGWindowID = kCGNullWindowID

    for info in windowList {
        guard let ownerPid = info[kCGWindowOwnerPID as String] as? pid_t, ownerPid == pid else { continue }
        guard let wid = info[kCGWindowNumber as String] as? CGWindowID else { continue }
        let name = (info[kCGWindowName as String] as? String) ?? ""
        if !windowTitle.isEmpty && !name.isEmpty && name != windowTitle { continue }
        if let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
           let bounds = CGRect(dictionaryRepresentation: boundsDict as CFDictionary),
           bounds.width > 200, bounds.height > 200 {
            targetBounds = bounds
            targetWindowId = wid
            break
        }
    }

    guard targetWindowId != kCGNullWindowID else { return [] }

    let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent("discussant-chat-\(UUID().uuidString).png")
    defer { try? FileManager.default.removeItem(at: tmpURL) }

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    proc.arguments = ["-x", "-o", "-l", "\(targetWindowId)", tmpURL.path]
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice

    do {
        try proc.run()
    } catch {
        return []
    }

    let deadline = Date().addingTimeInterval(2.0)
    while proc.isRunning && Date() < deadline {
        Thread.sleep(forTimeInterval: 0.02)
    }
    if proc.isRunning {
        proc.terminate()
        return []
    }
    guard proc.terminationStatus == 0, FileManager.default.fileExists(atPath: tmpURL.path) else {
        return []
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .fast
    request.usesLanguageCorrection = false

    let handler = VNImageRequestHandler(url: tmpURL, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return []
    }

    var recognizedLines: [String] = []
    if let observations = request.results {
        for obs in observations {
            if let top = obs.topCandidates(1).first {
                let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty { recognizedLines.append(text) }
            }
        }
    }
    return recognizedLines
}

func emitJSON(_ output: ReaderOutput) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(output), let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("{\"trusted\":false,\"windows\":[],\"messages\":[]}")
    }
}

if !AXIsProcessTrusted() {
    emitJSON(ReaderOutput(trusted: false, windows: [], messages: []))
    exit(0)
}

var windows: [WindowInfo] = []
var messages: [ChatMessage] = []

for app in NSWorkspace.shared.runningApplications {
    guard app.activationPolicy == .regular else { continue }
    let bundleId = app.bundleIdentifier ?? ""
    let appName = app.localizedName ?? bundleId
    let pid = app.processIdentifier
    let appElement = AXUIElementCreateApplication(pid)

    guard let axWindows = axAttribute(appElement, kAXWindowsAttribute as String) as? [AXUIElement] else {
        continue
    }

    for win in axWindows {
        let title = axString(win, kAXTitleAttribute as String)
        let docUrl = axString(win, kAXDocumentAttribute as String)
        guard let platform = detectPlatform(appName: appName, bundleId: bundleId, title: title, docUrl: docUrl) else {
            continue
        }

        windows.append(WindowInfo(app: appName, title: title, platform: platform))
        let axLines = collectAXLines(from: win)
        if !axLines.isEmpty {
            messages.append(ChatMessage(sender: "", text: "", time: "", platform: platform, app: appName, lines: axLines))
        } else {
            let ocrLines = ocrRightChatRegion(pid: pid, windowTitle: title)
            if !ocrLines.isEmpty {
                messages.append(ChatMessage(sender: "", text: "", time: "", platform: platform, app: appName, lines: ocrLines))
            }
        }
    }
}

emitJSON(ReaderOutput(trusted: true, windows: windows, messages: messages))
exit(0)
