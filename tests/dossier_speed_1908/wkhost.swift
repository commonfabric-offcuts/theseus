// The system WebKit host from the Safari investigation, restricted to one
// disposable origin. No Safari profile, automation permission or global input.
import Cocoa
import WebKit

func fail(_ text: String) -> Never {
    FileHandle.standardError.write(Data((text + "\n").utf8))
    exit(1)
}

final class Host: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    let frame = NSRect(x: 0, y: 0, width: 1280, height: 950)
    let url: URL
    let source: String
    var window: NSWindow!
    var web: WKWebView!
    var locks = [Bool]()
    var events = 0

    init(url: URL, source: String) {
        self.url = url
        self.source = source
    }

    func sampleLock() {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else {
            fail("No logged-in graphical session")
        }
        locks.append(session["CGSSessionScreenIsLocked"] as? Bool ?? false)
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        sampleLock()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "speed")
        config.userContentController.addUserScript(WKUserScript(
            source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: frame, configuration: config)
        web.navigationDelegate = self
        // This is the research host's per-view SPI. Never substitute a
        // different engine or a globally changed preference if it disappears.
        guard web.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) else {
            fail("System WebKit cannot disable window occlusion for this view")
        }
        web.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = web
        window.acceptsMouseMovedEvents = true
        window.orderFrontRegardless()
        web.load(URLRequest(url: url))
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url == url ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { fail("Web content process exited") }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else {
            fail("Invalid probe message")
        }
        sampleLock()
        if let error = body["error"] as? String { fail(error) }
        if let result = body["result"] as? String {
            guard let version = Bundle(for: WKWebView.self).object(forInfoDictionaryKey: "CFBundleVersion") as? String,
                  let report = try? JSONSerialization.jsonObject(with: Data(result.utf8)) else {
                fail("Missing framework build or opening report")
            }
            let output: [String: Any] = ["webkit": version, "macos": ProcessInfo.processInfo.operatingSystemVersionString,
                                         "locked": locks, "report": report]
            guard let data = try? JSONSerialization.data(withJSONObject: output) else { fail("Invalid report") }
            FileHandle.standardOutput.write(data)
            web.stopLoading()
            window.orderOut(nil)
            NSApp.terminate(nil)
            return
        }
        guard let x = body["x"] as? NSNumber, let y = body["y"] as? NSNumber else { fail("Missing click") }
        let point = NSPoint(x: CGFloat(x.doubleValue), y: frame.height - CGFloat(y.doubleValue))
        guard frame.contains(point) else { fail("Click outside view") }
        for type in [NSEvent.EventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
            events += 1
            let clicks = type == .mouseMoved ? 0 : 1
            guard let e = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: events, clickCount: clicks, pressure: type == .leftMouseDown ? 1 : 0)
                else { fail("Could not create input event") }
            switch type {
            case .mouseMoved: web.mouseMoved(with: e)
            case .leftMouseDown: web.mouseDown(with: e)
            default: web.mouseUp(with: e)
            }
        }
    }
}

let args = CommandLine.arguments
guard args.count == 2, let url = URL(string: args[1]), url.scheme == "http",
      url.host == "127.0.0.1", url.port != nil, url.user == nil, url.password == nil,
      let source = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8)
      else { fail("Expected a loopback fixture and the dossier probe") }
let app = NSApplication.shared
let host = Host(url: url, source: source)
app.delegate = host
app.setActivationPolicy(.accessory)
app.run()
