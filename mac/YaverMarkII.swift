// Yaver Mark II for the Mac: the whole of Yaver Mark II inside one app, running
// on this Mac with no website and no browser.
//  1. Everything Mark II needs is inside the app (Contents/Resources/web, made
//     by mac/bundle-web.sh): its pages and code, Three.js, MediaPipe and its
//     hand and pose models. A local server at http://127.0.0.1:8788 hands them
//     to the app's own window (a WKWebView), so the 3D Studio, the Academy, the
//     Tutor and CaliCoach work offline.
//  2. The same server runs Claude for the Tutor: Claude Code on this Mac, signed
//     in to Mustafa's Claude plan (/pair, /health, /ask, as in Mark One's
//     bridge). No Node, no Terminal commands, no API key.
//  3. "Set up Claude" opens a Terminal window that runs Anthropic's installer
//     (if Claude Code is missing) and the sign-in; nothing to type.
//
// Built on a Mac build server by .github/workflows/mac-app.yml (swiftc, no Xcode
// project) and published to the "mac-latest" release.
import AppKit
import Network
import WebKit

let PORT: UInt16 = 8788
let APP_URL = URL(string: "http://127.0.0.1:\(PORT)/")!
let ORIGINS = ["http://127.0.0.1:8788", "https://mskorkmaz08-del.github.io", "http://localhost:8765"]
// The bundled web app.
let WEB_ROOT: URL = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true).standardizedFileURL
let MODELS = ["sonnet", "opus", "haiku"]
let EFFORTS = ["low", "medium", "high"]

// ---- Files ---------------------------------------------------------------------------

let home = FileManager.default.homeDirectoryForCurrentUser
let supportDir: URL = {
  let dir = home.appendingPathComponent("Library/Application Support/Yaver Mark II", isDirectory: true)
  try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  return dir
}()

// The token Yaver's page picks up from /pair; every other request must carry it.
let TOKEN: String = {
  let file = supportDir.appendingPathComponent("token")
  if let t = try? String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), t.count >= 20 { return t }
  var bytes = [UInt8](repeating: 0, count: 18)
  _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
  let t = Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  try? t.write(to: file, atomically: true, encoding: .utf8)
  try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
  return t
}()

// ---- Updates -------------------------------------------------------------------------------

// The app updates itself from the "mac-latest" release: version.txt there holds the
// newest build number (CFBundleVersion). When it is newer, the zip downloads in the
// background and Yaver installs it by itself: a small script swaps the app and
// reopens it a few seconds later. No downloads or buttons for Mustafa.
let RELEASE = ProcessInfo.processInfo.environment["YAVER_UPDATE_URL"] ?? "https://github.com/mskorkmaz08-del/yaver-m2/releases/download/mac-latest/"
// The build server's tests run the app from a temp folder: don't move it to Applications.
let NO_MOVE = ProcessInfo.processInfo.environment["YAVER_NO_MOVE"] == "1"
let BUILD: Int = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0

final class Updater {
  var busy = false
  var ready: URL? = nil          // the new app, unpacked and waiting
  var readyBuild = 0
  var onReady: ((Int) -> Void)?
  var onStatus: ((String) -> Void)?
  let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.requestCachePolicy = .reloadIgnoringLocalCacheData
    c.timeoutIntervalForRequest = 30
    c.timeoutIntervalForResource = 1800
    return URLSession(configuration: c)
  }()

  var appURL: URL { Bundle.main.bundleURL }
  // An app opened straight from Downloads runs from a read-only copy macOS makes.
  var canReplace: Bool {
    !appURL.path.contains("/AppTranslocation/") && FileManager.default.isWritableFile(atPath: appURL.deletingLastPathComponent().path)
  }

  func check(manual: Bool = false) {
    if let _ = ready { onReady?(readyBuild); return }
    if busy { if manual { onStatus?("Already downloading an update…") }; return }
    busy = true
    var req = URLRequest(url: URL(string: RELEASE + "version.txt")!)
    req.cachePolicy = .reloadIgnoringLocalCacheData
    session.dataTask(with: req) { data, resp, _ in
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let latest = Int(String(data: data ?? Data(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "") ?? 0
      log("update check: this \(BUILD), latest \(latest) (HTTP \(code))")
      guard code == 200, latest > BUILD else {
        self.busy = false
        if manual { DispatchQueue.main.async { self.onStatus?(code == 200 ? "Yaver Mark II is up to date (build \(BUILD))." : "Couldn't reach the update server. Check the internet and try again.") } }
        return
      }
      if manual { DispatchQueue.main.async { self.onStatus?("Downloading build \(latest)…") } }
      self.download(latest, manual: manual)
    }.resume()
  }

  private func download(_ build: Int, manual: Bool) {
    session.downloadTask(with: URL(string: RELEASE + "Yaver-Mark-II-Mac.zip")!) { tmp, resp, err in
      defer { self.busy = false }
      let fm = FileManager.default
      let dir = supportDir.appendingPathComponent("update", isDirectory: true)
      try? fm.removeItem(at: dir)
      try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
      guard let tmp = tmp, (resp as? HTTPURLResponse)?.statusCode == 200 else {
        log("update download failed: \(err?.localizedDescription ?? "HTTP")")
        if manual { DispatchQueue.main.async { self.onStatus?("The download failed. Try again later.") } }
        return
      }
      let zip = dir.appendingPathComponent("update.zip")
      try? fm.moveItem(at: tmp, to: zip)
      let r = run("/usr/bin/ditto", ["-x", "-k", zip.path, dir.path], timeout: 300)
      try? fm.removeItem(at: zip)
      let app = dir.appendingPathComponent("Yaver Mark II.app")
      let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
      let got = Int(info?["CFBundleVersion"] as? String ?? "") ?? 0
      guard r.status == 0, got >= build, fm.fileExists(atPath: app.appendingPathComponent("Contents/MacOS/YaverMarkII").path) else {
        log("update unpack failed: code \(r.status), build \(got)")
        if manual { DispatchQueue.main.async { self.onStatus?("The update didn't unpack. Try again later.") } }
        return
      }
      _ = run("/usr/bin/xattr", ["-cr", app.path])
      log("update ready: build \(got)")
      DispatchQueue.main.async { self.ready = app; self.readyBuild = got; self.onReady?(got) }
    }.resume()
  }

  // Quit, swap the app in place, open the new one.
  func install() {
    guard let new = ready else { return }
    let script = supportDir.appendingPathComponent("install-update.sh")
    let old = appURL.path
    let sh = """
    #!/bin/bash
    while kill -0 \(ProcessInfo.processInfo.processIdentifier) 2>/dev/null; do sleep 0.3; done
    rm -rf "\(old).old"
    mv "\(old)" "\(old).old" && mv "\(new.path)" "\(old)" && rm -rf "\(old).old" || { [ -d "\(old)" ] || mv "\(old).old" "\(old)"; }
    open "\(old)"
    """
    try? sh.write(to: script, atomically: true, encoding: .utf8)
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/bash")
    p.arguments = [script.path]
    try? p.run()
    NSApp.terminate(nil)
  }
}

// ---- Claude Code -------------------------------------------------------------------------

// A PATH with the places Claude Code is usually installed (apps opened from the
// Dock don't get the Terminal's PATH).
let searchPath: String = {
  let h = home.path
  let extra = ["\(h)/.local/bin", "\(h)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin", "\(h)/.npm-global/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
  let current = (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
  var seen = Set<String>(), out: [String] = []
  for p in extra + current where !p.isEmpty && seen.insert(p).inserted { out.append(p) }
  return out.joined(separator: ":")
}()

func claudeEnvironment() -> [String: String] {
  var env = ProcessInfo.processInfo.environment
  env["PATH"] = searchPath
  env["HOME"] = home.path
  // A key here would bill the API instead of the Claude plan.
  env.removeValue(forKey: "ANTHROPIC_API_KEY")
  return env
}

func findClaude() -> String? {
  for dir in searchPath.split(separator: ":") {
    let p = "\(dir)/claude"
    if FileManager.default.isExecutableFile(atPath: p) { return p }
  }
  return nil
}

struct RunResult { let status: Int32; let out: Data; let err: Data; let timedOut: Bool }

// Runs a program, feeding `input` to it, and waits (call off the main thread).
func run(_ exe: String, _ args: [String], input: Data? = nil, cwd: URL? = nil, timeout: TimeInterval = 30) -> RunResult {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: exe)
  p.arguments = args
  p.environment = claudeEnvironment()
  if let cwd = cwd { p.currentDirectoryURL = cwd }
  let inPipe = Pipe(), outPipe = Pipe(), errPipe = Pipe()
  p.standardInput = inPipe
  p.standardOutput = outPipe
  p.standardError = errPipe
  do { try p.run() } catch { return RunResult(status: -1, out: Data(), err: Data(error.localizedDescription.utf8), timedOut: false) }
  var out = Data(), err = Data()
  let group = DispatchGroup()
  group.enter(); DispatchQueue.global().async { out = outPipe.fileHandleForReading.readDataToEndOfFile(); group.leave() }
  group.enter(); DispatchQueue.global().async { err = errPipe.fileHandleForReading.readDataToEndOfFile(); group.leave() }
  if let input = input { try? inPipe.fileHandleForWriting.write(contentsOf: input) }
  try? inPipe.fileHandleForWriting.close()
  var timedOut = false
  let deadline = DispatchTime.now() + timeout
  if group.wait(timeout: deadline) == .timedOut { timedOut = true; p.terminate(); group.wait() }
  p.waitUntilExit()
  return RunResult(status: p.terminationStatus, out: out, err: err, timedOut: timedOut)
}

enum ClaudeState { case missing, signedOut, ready }

func claudeState() -> ClaudeState {
  guard let exe = findClaude() else { return .missing }
  let r = run(exe, ["auth", "status"], timeout: 20)
  return r.status == 0 ? .ready : .signedOut
}

// One answer from Claude Code: no tools, structured JSON output.
func askClaude(_ body: [String: Any]) -> (Int, [String: Any]) {
  guard let exe = findClaude() else { return (502, ["error": "Claude Code isn't installed. Open the Yaver Mark II app and click Set up Claude."]) }
  guard let prompt = body["prompt"] as? String, !prompt.isEmpty, let schema = body["schema"] as? [String: Any],
        let schemaData = try? JSONSerialization.data(withJSONObject: schema), let schemaText = String(data: schemaData, encoding: .utf8)
  else { return (400, ["error": "prompt and schema are needed"]) }
  let model = MODELS.contains(body["model"] as? String ?? "") ? body["model"] as! String : "sonnet"
  let effort = EFFORTS.contains(body["effort"] as? String ?? "") ? body["effort"] as! String : "low"
  let system = (body["system"] as? String) ?? "You are Yaver, a personal assistant."
  // An empty folder, so Claude Code reads no project files.
  let work = FileManager.default.temporaryDirectory.appendingPathComponent("yaver-m2-\(UUID().uuidString)")
  try? FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: work) }
  let args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--no-session-persistence",
              "--json-schema", schemaText, "--system-prompt", system, "--model", model, "--effort", effort]
  let started = Date()
  let r = run(exe, args, input: Data(prompt.utf8), cwd: work, timeout: 300)
  log("answered /ask in \(String(format: "%.1f", Date().timeIntervalSince(started))) s (exit \(r.status))")
  if r.timedOut { return (502, ["error": "Claude on the Mac took too long."]) }
  guard let json = try? JSONSerialization.jsonObject(with: r.out) as? [String: Any] else {
    let msg = String(data: r.err.isEmpty ? r.out : r.err, encoding: .utf8) ?? "Claude Code failed"
    return (502, ["error": String(msg.trimmingCharacters(in: .whitespacesAndNewlines).prefix(400))])
  }
  if (json["is_error"] as? Bool) == true {
    return (502, ["error": String(String(describing: json["result"] ?? json["subtype"] ?? "Claude returned an error").prefix(400))])
  }
  return (200, ["result": json["structured_output"] ?? json["result"] ?? ""])
}

// ---- The local server (http://127.0.0.1:8788) ---------------------------------------------

func log(_ s: String) {
  let line = "\(Date()) \(s)\n"
  let file = supportDir.appendingPathComponent("app.log")
  if let h = try? FileHandle(forWritingTo: file) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
  else { try? line.write(to: file, atomically: true, encoding: .utf8) }
}

final class Server {
  private var listener: NWListener?
  var running = false
  var onChange: () -> Void = {}

  var failure: String? = nil
  var tries = 0

  func start() {
    tries += 1
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: PORT)!)
    params.allowLocalEndpointReuse = true
    guard let l = try? NWListener(using: params) else { log("could not create the listener"); return }
    l.newConnectionHandler = { [weak self] c in self?.serve(c) }
    l.stateUpdateHandler = { [weak self] state in
      switch state {
      case .ready: self?.running = true; log("listening on 127.0.0.1:\(PORT)")
      case .failed(let e):
        self?.running = false
        log("listener failed: \(e)")
        self?.listener?.cancel()
        self?.failure = "\(e)"
      default: break
      }
      DispatchQueue.main.async { self?.onChange() }
    }
    l.start(queue: .global())
    listener = l
  }

  private func serve(_ c: NWConnection) {
    c.start(queue: .global())
    receive(c, Data())
  }

  private func receive(_ c: NWConnection, _ buffer: Data) {
    c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, error in
      guard let self = self else { return }
      var buf = buffer
      if let data = data { buf.append(data) }
      if buf.count > 3_000_000 { return self.reply(c, 413, ["error": "Message too large"], origin: nil) }
      if let req = Request(buf) {
        DispatchQueue.global().async { self.handle(c, req) }
      } else if done || error != nil {
        c.cancel()
      } else {
        self.receive(c, buf)
      }
    }
  }

  private func handle(_ c: NWConnection, _ req: Request) {
    let origin = req.headers["origin"]
    if req.method == "OPTIONS" { return reply(c, 204, nil, origin: origin) }
    let localHost = req.headers["host"].map { $0.hasPrefix("127.0.0.1") || $0.hasPrefix("localhost") } ?? false
    // Yaver's page on this Mac picks up the token here; other web pages can't read the answer.
    if req.method == "GET" && req.path == "/pair" {
      guard localHost, let o = origin, ORIGINS.contains(o) else { return reply(c, 403, ["error": "Pairing works only from Yaver on this Mac."], origin: origin) }
      return reply(c, 200, ["url": "http://127.0.0.1:\(PORT)", "token": TOKEN], origin: origin)
    }
    if req.method == "GET" && !["/health", "/ask"].contains(req.path) { return serveFile(c, req.path) }
    guard req.headers["authorization"] == "Bearer \(TOKEN)" else { return reply(c, 401, ["error": "Wrong token."], origin: origin) }
    if req.method == "GET" && req.path == "/health" { return reply(c, 200, ["ok": true, "name": "yaver-m2-app", "ask": true], origin: origin) }
    if req.method == "POST" && req.path == "/ask" {
      guard let body = try? JSONSerialization.jsonObject(with: req.body) as? [String: Any] else { return reply(c, 400, ["error": "Bad JSON"], origin: origin) }
      let (status, out) = askClaude(body)
      return reply(c, status, out, origin: origin)
    }
    reply(c, 404, ["error": "Not found"], origin: origin)
  }

  // The app's own files, from inside the app.
  private func serveFile(_ c: NWConnection, _ rawPath: String) {
    var path = rawPath.removingPercentEncoding ?? rawPath
    if path.hasSuffix("/") { path += "index.html" }
    let file = WEB_ROOT.appendingPathComponent(String(path.drop(while: { $0 == "/" }))).standardizedFileURL
    var isDir: ObjCBool = false
    guard file.path.hasPrefix(WEB_ROOT.path + "/"), FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir) else {
      return send(c, 404, "Not Found", ["Content-Type": "text/plain"], Data("Not found".utf8))
    }
    if isDir.boolValue { return send(c, 301, "Moved Permanently", ["Location": rawPath + "/"], Data()) }
    guard let data = try? Data(contentsOf: file, options: .mappedIfSafe) else { return send(c, 500, "Error", [:], Data()) }
    let types = ["html": "text/html; charset=utf-8", "js": "text/javascript", "mjs": "text/javascript", "cjs": "text/javascript",
                 "css": "text/css", "json": "application/json", "webmanifest": "application/manifest+json", "wasm": "application/wasm",
                 "svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "ino": "text/plain; charset=utf-8", "md": "text/plain; charset=utf-8"]
    let type = file.lastPathComponent.hasSuffix("+esm") ? "text/javascript" : types[file.pathExtension.lowercased()] ?? "application/octet-stream"
    send(c, 200, "OK", ["Content-Type": type, "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"], data)
  }

  private func send(_ c: NWConnection, _ status: Int, _ reason: String, _ headers: [String: String], _ body: Data) {
    var head = "HTTP/1.1 \(status) \(reason)\r\n"
    for (k, v) in headers { head += "\(k): \(v)\r\n" }
    head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
    var data = Data(head.utf8)
    data.append(body)
    c.send(content: data, completion: .contentProcessed { _ in c.cancel() })
  }

  private func reply(_ c: NWConnection, _ status: Int, _ obj: [String: Any]?, origin: String?) {
    let allow = origin.flatMap { ORIGINS.contains($0) ? $0 : nil } ?? ORIGINS[0]
    let body = obj.flatMap { try? JSONSerialization.data(withJSONObject: $0) } ?? Data()
    let reason = [200: "OK", 204: "No Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 413: "Payload Too Large", 502: "Bad Gateway"][status] ?? "OK"
    var head = "HTTP/1.1 \(status) \(reason)\r\n"
    head += "Access-Control-Allow-Origin: \(allow)\r\nAccess-Control-Allow-Headers: authorization, content-type\r\n"
    head += "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Private-Network: true\r\nVary: Origin\r\n"
    if obj != nil { head += "Content-Type: application/json\r\n" }
    head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
    var data = Data(head.utf8)
    data.append(body)
    c.send(content: data, completion: .contentProcessed { _ in c.cancel() })
  }
}

// A whole HTTP request, or nil while more bytes are needed.
struct Request {
  let method: String, path: String, headers: [String: String], body: Data
  init?(_ data: Data) {
    guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
    guard let head = String(data: data[data.startIndex..<end.lowerBound], encoding: .utf8) else { return nil }
    var lines = head.components(separatedBy: "\r\n")
    let first = lines.removeFirst().split(separator: " ")
    guard first.count >= 2 else { return nil }
    var headers: [String: String] = [:]
    for line in lines {
      guard let colon = line.firstIndex(of: ":") else { continue }
      headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
    }
    let length = Int(headers["content-length"] ?? "0") ?? 0
    let body = data[end.upperBound...]
    guard body.count >= length else { return nil }
    method = String(first[0])
    path = String(first[1].split(separator: "?").first ?? "")
    self.headers = headers
    self.body = Data(body.prefix(length))
  }
}

// ---- Opening Yaver ---------------------------------------------------------------------------

// One click: a Terminal window that installs Claude Code if it's missing and signs in.
func setUpClaude() {
  let script = """
  #!/bin/bash
  clear
  echo "Setting up Claude for Yaver Mark II"
  echo "-----------------------------------"
  export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
  if ! command -v claude >/dev/null 2>&1; then
    echo; echo "Installing Claude Code with Anthropic's official installer..."
    curl -fsSL https://claude.ai/install.sh | bash
    export PATH="$HOME/.local/bin:$PATH"
  fi
  if ! command -v claude >/dev/null 2>&1; then
    echo; echo "Claude Code didn't install. Send a photo of this window to Claude in your Yaver project."
    exit 1
  fi
  if claude auth status >/dev/null 2>&1; then
    echo; echo "Claude is already signed in."
  else
    echo; echo "Your browser opens now: sign in with your Claude account (the one with your Pro plan)."
    claude auth login
  fi
  echo; echo "All done. Close this window and go back to Yaver Mark II."
  """
  let file = supportDir.appendingPathComponent("Set up Claude.command")
  try? script.write(to: file, atomically: true, encoding: .utf8)
  try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
  NSWorkspace.shared.open(file)
}

// ---- The windows ---------------------------------------------------------------------------

// The main window: Yaver Mark II itself.
final class YaverWindow: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
  var window: NSWindow!
  var web: WKWebView!
  var onSetup: () -> Void = {}

  func build() {
    let config = WKWebViewConfiguration()
    config.mediaTypesRequiringUserActionForPlayback = []
    config.userContentController.add(self, name: "yaverMac")
    // Tells the page it's inside the Mac app.
    config.userContentController.addUserScript(WKUserScript(source: "window.yaverMacApp = { version: 2 }; window.__yaverErrors = []; addEventListener('error', function (e) { __yaverErrors.push(String(e.message)); }); addEventListener('unhandledrejection', function (e) { __yaverErrors.push(String(e.reason && e.reason.message || e.reason)); });", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    web = WKWebView(frame: .zero, configuration: config)
    web.uiDelegate = self
    web.navigationDelegate = self
    if #available(macOS 13.3, *) { web.isInspectable = true }
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 840), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Yaver Mark II"
    window.isReleasedWhenClosed = false
    window.collectionBehavior = [.fullScreenPrimary]
    window.minSize = NSSize(width: 800, height: 560)
    window.contentView = web
    window.setFrameAutosaveName("YaverMain")
    if !window.setFrameUsingName("YaverMain") { window.center() }
  }

  func load() { web.load(URLRequest(url: APP_URL)) }

  // Never a blank window: when the page can't load, say why and offer a retry.
  func showProblem(_ title: String, _ detail: String) {
    let esc = { (t: String) in t.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;") }
    let html = """
    <!doctype html><meta charset="utf-8"><body style="background:#0b0f17;color:#e8eefc;font:15px -apple-system,sans-serif;padding:48px;line-height:1.5">
    <h2 style="color:#7cc4ff">\(esc(title))</h2><p>\(esc(detail))</p>
    <p><a href="yaver-retry:" style="color:#0b0f17;background:#7cc4ff;padding:9px 18px;border-radius:8px;text-decoration:none;font-weight:600">Try again</a></p>
    <p style="color:#8894aa;font-size:12px">If it keeps happening, send Claude a photo of this screen. Details: macOS \(ProcessInfo.processInfo.operatingSystemVersionString), build \(BUILD).</p>
    """
    web.loadHTMLString(html, baseURL: nil)
  }
  var onRetry: () -> Void = {}

  // The page's renderer crashed (e.g. out of memory): that leaves a white window, so reload.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    log("web content process ended; reloading")
    load()
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    log("page load failed: \(error.localizedDescription)")
    showProblem("Yaver couldn't open its page", error.localizedDescription)
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    log("page failed: \(error.localizedDescription)")
  }
  func show() { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }

  // Camera and microphone: the page asks, macOS asks him once for the app.
  @available(macOS 12.0, *)
  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(origin.host == "127.0.0.1" ? .grant : .deny)
  }

  // Links that open a new tab go to his browser.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url { NSWorkspace.shared.open(url) }
    return nil
  }

  // Pages of the app stay in the app; anything else opens in his browser.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.allow) }
    if url.scheme == "yaver-retry" { decisionHandler(.cancel); onRetry(); return }
    let ours = url.host == "127.0.0.1" || ["about", "blob", "data"].contains(url.scheme ?? "")
    if ours || action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
    NSWorkspace.shared.open(url)
    decisionHandler(.cancel)
  }

  // A line in the log once the page is up (for checking the app on the build server).
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
      webView.evaluateJavaScript("[document.title, document.body.dataset.view, String(window.studioStarted), (window.__yaverErrors || []).join(' | ')].join(' ; ')") { out, err in
        log("page: \(out ?? err.map { String(describing: $0) } ?? "?")")
      }
      // Errors on the page show as a small strip at the top, so a broken screen explains itself.
      let js = "(function(){var e=window.__yaverErrors||[];if(!e.length||document.getElementById('yaver-errs'))return;var d=document.createElement('div');d.id='yaver-errs';d.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#5a1620;color:#fff;font:12px -apple-system,sans-serif;padding:6px 12px;white-space:pre-wrap';d.textContent='Yaver hit an error (send Claude a photo of this): '+e.slice(0,4).join(' | ');d.onclick=function(){d.remove()};document.documentElement.appendChild(d)})()"
      if webView.url?.host == "127.0.0.1" { webView.evaluateJavaScript(js, completionHandler: nil) }
    }
  }

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let a = NSAlert(); a.messageText = message; a.runModal(); completionHandler()
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    if (message.body as? String) == "setupClaude" { onSetup() }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  let server = Server()
  let yaver = YaverWindow()
  let updater = Updater()
  var updateTimer: Timer?
  var setupWindow: NSWindow!
  let status = NSTextField(labelWithString: "Checking Claude…")
  let serverLine = NSTextField(labelWithString: "")
  let setupButton = NSButton(title: "Set up Claude", target: nil, action: nil)
  var state: ClaudeState? = nil
  var poll: Timer?
  var loaded = false

  // An older copy still running (the first Mac app stayed open in the background)
  // holds port 8788, and then this window stays white. Close it first.
  func closeOtherCopies() {
    let me = ProcessInfo.processInfo.processIdentifier
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "").filter { $0.processIdentifier != me }
    for o in others { log("closing another running copy (pid \(o.processIdentifier))"); o.terminate() }
    let until = Date().addingTimeInterval(3)
    while others.contains(where: { !$0.isTerminated }) && Date() < until { RunLoop.current.run(until: Date().addingTimeInterval(0.1)) }
    for o in others where !o.isTerminated { o.forceTerminate() }
    // Anything else of ours still holding the port (a copy started from Terminal, say).
    let r = run("/usr/sbin/lsof", ["-nP", "-t", "-iTCP:\(PORT)", "-sTCP:LISTEN"])
    for pidText in String(decoding: r.out, as: UTF8.self).split(separator: "\n") {
      guard let pid = Int32(pidText), pid != me else { continue }
      let path = run("/bin/ps", ["-o", "comm=", "-p", "\(pid)"]).out
      let name = String(decoding: path, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
      log("port \(PORT) is held by pid \(pid): \(name)")
      if name.hasSuffix("/YaverMarkII") { kill(pid, SIGTERM); usleep(500_000) }
    }
  }

  // Start the server; if the port is busy, try again a few times, then explain on screen.
  func startServer() {
    server.failure = nil
    server.start()
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      guard let self = self, !self.server.running else { return }
      if self.server.tries < 4 { self.closeOtherCopies(); self.startServer(); return }
      let r = run("/usr/sbin/lsof", ["-nP", "-iTCP:\(PORT)", "-sTCP:LISTEN"])
      let who = String(decoding: r.out, as: UTF8.self).split(separator: "\n").dropFirst().first.map { String($0.split(separator: " ").first ?? "") } ?? ""
      self.yaver.showProblem("Yaver's local server couldn't start",
        who.isEmpty ? "Port \(PORT) on this Mac is busy or blocked (\(self.server.failure ?? "no answer")). Quit Yaver Mark II and open it again, or restart the Mac."
                    : "Another app, \(who), is using port \(PORT). Quit it (or restart the Mac), then click Try again.")
    }
  }

  // Opened from Downloads (or anywhere else)? Put the app in Applications and reopen
  // it from there, so it can always update itself.
  func moveToApplications() -> Bool {
    let here = Bundle.main.bundleURL
    if NO_MOVE || here.path.hasPrefix("/Applications/") || here.path.hasPrefix(home.path + "/Applications/") { return false }
    let fm = FileManager.default
    let system = URL(fileURLWithPath: "/Applications", isDirectory: true)
    let dir = fm.isWritableFile(atPath: system.path) ? system : home.appendingPathComponent("Applications", isDirectory: true)
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let dest = dir.appendingPathComponent("Yaver Mark II.app")
    // An older copy there (maybe still running) goes first.
    for o in NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "") where o.processIdentifier != ProcessInfo.processInfo.processIdentifier { o.forceTerminate() }
    let tmp = dir.appendingPathComponent(".Yaver Mark II.app.new")
    try? fm.removeItem(at: tmp)
    let r = run("/usr/bin/ditto", [here.path, tmp.path], timeout: 300)
    guard r.status == 0 else { log("move to Applications failed: \(String(decoding: r.err, as: UTF8.self))"); try? fm.removeItem(at: tmp); return false }
    _ = run("/usr/bin/xattr", ["-cr", tmp.path])
    try? fm.removeItem(at: dest)
    do { try fm.moveItem(at: tmp, to: dest) } catch { log("move to Applications failed: \(error)"); return false }
    log("moved to \(dest.path); reopening from there")
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/bash")
    p.arguments = ["-c", "sleep 1; open \"$0\"", dest.path]
    try? p.run()
    return true
  }

  func applicationDidFinishLaunching(_ note: Notification) {
    log("start: build \(BUILD), macOS \(ProcessInfo.processInfo.operatingSystemVersionString), \(Bundle.main.bundlePath)")
    if moveToApplications() { NSApp.terminate(nil); return }
    closeOtherCopies()
    buildMenu()
    yaver.build()
    yaver.onSetup = { [weak self] in self?.showSetup(); self?.setupClicked() }
    buildSetupWindow()
    server.onChange = { [weak self] in
      guard let self = self else { return }
      self.refreshServer()
      if self.server.running && !self.loaded { self.loaded = true; self.yaver.load() }
    }
    yaver.onRetry = { [weak self] in
      guard let self = self else { return }
      if self.server.running { self.yaver.load() } else { self.server.tries = 0; self.closeOtherCopies(); self.startServer() }
    }
    startServer()
    yaver.show()
    refresh()
    startUpdates()
  }

  // Check right after opening, every 30 minutes, and when the Mac wakes up.
  // A new build installs by itself.
  func startUpdates() {
    updater.onReady = { [weak self] b in self?.installNow(b) }
    updater.onStatus = { msg in
      let a = NSAlert(); a.messageText = "Updates"; a.informativeText = msg; a.runModal()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.updater.check() }
    updateTimer = Timer.scheduledTimer(withTimeInterval: 30 * 60, repeats: true) { [weak self] _ in self?.updater.check() }
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
      DispatchQueue.main.asyncAfter(deadline: .now() + 20) { self?.updater.check() }
    }
  }

  // Install at once: a short note on the page, then the app swaps itself and reopens.
  func installNow(_ build: Int) {
    guard updater.canReplace else { log("update \(build) ready but the app can't replace itself here"); return }
    log("installing build \(build)")
    let js = "(function(){var d=document.createElement('div');d.textContent='Updating Yaver Mark II… back in a few seconds';d.style.cssText='position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:2147483647;background:#0b1626;color:#7cc4ff;border:1px solid #7cc4ff;border-radius:8px;padding:8px 16px;font:13px -apple-system,sans-serif';document.documentElement.appendChild(d)})()"
    yaver.web.evaluateJavaScript(js, completionHandler: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.updater.install() }
  }

  @objc func updatesClicked() { updater.check(manual: true) }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { yaver.show() }
    return true
  }
  // Closing the window quits: Yaver and its Claude helper stop together.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationDidBecomeActive(_ note: Notification) { refresh() }

  func buildMenu() {
    let main = NSMenu()
    func menu(_ title: String, _ items: [NSMenuItem]) {
      let item = NSMenuItem(); let m = NSMenu(title: title)
      items.forEach { m.addItem($0) }
      item.submenu = m; main.addItem(item)
    }
    func item(_ title: String, _ action: Selector, _ key: String, _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key); i.keyEquivalentModifierMask = mods; i.target = target; return i
    }
    menu("Yaver Mark II", [
      item("Claude Setup…", #selector(showSetupClicked), ",", target: self),
      item("Check for Updates…", #selector(updatesClicked), "u", target: self),
      .separator(),
      item("Hide Yaver Mark II", #selector(NSApplication.hide(_:)), "h"),
      item("Quit Yaver Mark II", #selector(NSApplication.terminate(_:)), "q"),
    ])
    // Without these, Cmd+C / Cmd+V don't work in the page's text boxes.
    menu("Edit", [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "z", [.command, .shift]),
      .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    menu("View", [
      item("Reload", #selector(reloadClicked), "r", target: self),
      item("Home", #selector(homeClicked), "1", target: self),
      .separator(),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    menu("Window", [
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Close", #selector(NSWindow.performClose(_:)), "w"),
    ])
    menu("Help", [
      item("Show Log", #selector(logClicked), "l", [.command, .option], target: self),
    ])
    NSApp.mainMenu = main
  }

  // The small Claude window: is Claude ready, and one click to set it up.
  func buildSetupWindow() {
    setupWindow = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 250), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    setupWindow.title = "Claude for Yaver"
    setupWindow.isReleasedWhenClosed = false
    let title = NSTextField(labelWithString: "Claude for Yaver")
    title.font = .systemFont(ofSize: 18, weight: .bold)
    let intro = NSTextField(wrappingLabelWithString: "The Tutor uses Claude Code on this Mac, on your Claude plan. It runs inside this app: no Terminal commands, no API key.")
    intro.textColor = .secondaryLabelColor
    status.font = .systemFont(ofSize: 13, weight: .medium)
    status.lineBreakMode = .byWordWrapping
    status.maximumNumberOfLines = 4
    status.preferredMaxLayoutWidth = 388
    setupButton.target = self
    setupButton.action = #selector(setupClicked)
    setupButton.bezelStyle = .rounded
    setupButton.keyEquivalent = "\r"
    let check = NSButton(title: "Check again", target: self, action: #selector(checkClicked))
    check.bezelStyle = .rounded
    serverLine.textColor = .tertiaryLabelColor
    serverLine.font = .systemFont(ofSize: 11)
    let buttons = NSStackView(views: [setupButton, check])
    buttons.spacing = 8
    let stack = NSStackView(views: [title, intro, status, buttons, serverLine])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 12
    stack.edgeInsets = NSEdgeInsets(top: 20, left: 26, bottom: 20, right: 26)
    stack.translatesAutoresizingMaskIntoConstraints = false
    let content = NSView()
    content.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
      stack.topAnchor.constraint(equalTo: content.topAnchor),
      stack.bottomAnchor.constraint(lessThanOrEqualTo: content.bottomAnchor),
      intro.widthAnchor.constraint(equalToConstant: 388),
    ])
    setupWindow.contentView = content
    setupWindow.center()
  }

  func showSetup() { setupWindow.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }

  func refreshServer() {
    serverLine.stringValue = server.running ? "Running inside the app on this Mac (port \(PORT))." : "The app's local server couldn't start. Quit Yaver Mark II and open it again."
  }

  func refresh() {
    DispatchQueue.global().async {
      let s = claudeState()
      DispatchQueue.main.async { self.show(s) }
    }
  }

  func show(_ s: ClaudeState) {
    let first = state == nil
    state = s
    // While he's setting up, keep the "follow the Terminal window" line.
    if poll != nil && s != .ready { refreshServer(); return }
    switch s {
    case .ready:
      status.stringValue = "✅ Claude is ready. The Tutor uses it on your Claude plan."
      setupButton.isHidden = true
      if poll != nil { poll?.invalidate(); poll = nil; yaver.web.evaluateJavaScript("window.dispatchEvent(new Event('yaver-claude-ready'))") }
    case .missing:
      status.stringValue = "Claude Code isn't on this Mac yet. Click Set up Claude: a Terminal window installs it and your browser opens to sign in. You don't type anything."
      setupButton.isHidden = false
    case .signedOut:
      status.stringValue = "Claude Code is installed but not signed in. Click Set up Claude and sign in with your Claude account in the browser."
      setupButton.isHidden = false
    }
    refreshServer()
    // The first time Claude isn't ready, show the setup window next to Yaver.
    if first && s != .ready { showSetup() }
  }

  @objc func showSetupClicked() { showSetup(); refresh() }
  @objc func logClicked() { NSWorkspace.shared.open(supportDir.appendingPathComponent("app.log")) }
  @objc func reloadClicked() { yaver.web.reload() }
  @objc func homeClicked() { yaver.load() }
  @objc func checkClicked() { status.stringValue = "Checking Claude…"; refresh() }
  @objc func setupClicked() {
    setUpClaude()
    status.stringValue = "Follow the Terminal window and the browser. This updates by itself when you're signed in."
    poll?.invalidate()
    poll = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refresh() }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
