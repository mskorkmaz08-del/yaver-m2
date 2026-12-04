// Yaver Mark II for the Mac: a small app that
//  1. opens Yaver Mark II (the web app) in its own Chrome window, and
//  2. runs Claude for it while it's open: Claude Code on this Mac, signed in to
//     Mustafa's Claude plan, answers the Tutor room through a tiny local server
//     at http://127.0.0.1:8788 (the same protocol as Mark One's bridge: /pair,
//     /health, /ask). No Node, no Terminal commands, no API key.
//  3. sets Claude Code up with one click: it opens a Terminal window that runs
//     Anthropic's installer (if Claude Code is missing) and the sign-in.
//
// Built on a Mac build server by .github/workflows/mac-app.yml (swiftc, no Xcode
// project) and published to the "mac-latest" release.
import AppKit
import Network

let APP_URL = URL(string: "https://mskorkmaz08-del.github.io/yaver-m2/")!
let PORT: UInt16 = 8788
let ORIGINS = ["https://mskorkmaz08-del.github.io", "http://localhost:8765"]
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

  func start() {
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: PORT)!)
    params.allowLocalEndpointReuse = true
    guard let l = try? NWListener(using: params) else { log("could not create the listener"); return }
    l.newConnectionHandler = { [weak self] c in self?.serve(c) }
    l.stateUpdateHandler = { [weak self] state in
      switch state {
      case .ready: self?.running = true; log("listening on 127.0.0.1:\(PORT)")
      case .failed(let e): self?.running = false; log("listener failed: \(e)")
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
    guard req.headers["authorization"] == "Bearer \(TOKEN)" else { return reply(c, 401, ["error": "Wrong token."], origin: origin) }
    if req.method == "GET" && req.path == "/health" { return reply(c, 200, ["ok": true, "name": "yaver-m2-app", "ask": true], origin: origin) }
    if req.method == "POST" && req.path == "/ask" {
      guard let body = try? JSONSerialization.jsonObject(with: req.body) as? [String: Any] else { return reply(c, 400, ["error": "Bad JSON"], origin: origin) }
      let (status, out) = askClaude(body)
      return reply(c, status, out, origin: origin)
    }
    reply(c, 404, ["error": "Not found"], origin: origin)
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

func openYaver() {
  let chrome = ["/Applications/Google Chrome.app", "\(home.path)/Applications/Google Chrome.app"].first { FileManager.default.fileExists(atPath: $0) }
  if let chrome = chrome {
    // Its own window, like an app (the camera, voice and 3D all work as in Chrome).
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    p.arguments = ["-na", chrome, "--args", "--app=\(APP_URL.absoluteString)"]
    try? p.run()
  } else {
    NSWorkspace.shared.open(APP_URL)
  }
}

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

// ---- The window ---------------------------------------------------------------------------

final class AppDelegate: NSObject, NSApplicationDelegate {
  let server = Server()
  var window: NSWindow!
  let status = NSTextField(labelWithString: "Checking Claude…")
  let serverLine = NSTextField(labelWithString: "")
  let setupButton = NSButton(title: "Set up Claude", target: nil, action: nil)
  var state: ClaudeState? = nil
  var poll: Timer?

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMenu()
    buildWindow()
    server.onChange = { [weak self] in self?.refreshServer() }
    server.start()
    refresh()
    openYaver()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return true
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  func applicationDidBecomeActive(_ note: Notification) { refresh() }

  func buildMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem()
    main.addItem(appItem)
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "Open Yaver", action: #selector(openClicked), keyEquivalent: "o")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Hide Yaver Mark II", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(withTitle: "Quit Yaver Mark II", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    let windowItem = NSMenuItem()
    main.addItem(windowItem)
    let windowMenu = NSMenu(title: "Window")
    windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windowItem.submenu = windowMenu
    NSApp.mainMenu = main
  }

  func buildWindow() {
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 300), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    window.title = "Yaver Mark II"
    window.isReleasedWhenClosed = false
    window.center()

    let title = NSTextField(labelWithString: "YAVER MARK II")
    title.font = .systemFont(ofSize: 22, weight: .bold)
    title.textColor = NSColor(red: 0.30, green: 0.79, blue: 1.0, alpha: 1)
    let intro = NSTextField(wrappingLabelWithString: "Keep this app open while you use Yaver: it lets the Tutor use Claude on this Mac, on your Claude plan.")
    intro.textColor = .secondaryLabelColor
    let open = NSButton(title: "Open Yaver", target: self, action: #selector(openClicked))
    open.bezelStyle = .rounded
    open.keyEquivalent = "\r"
    open.controlSize = .large
    status.font = .systemFont(ofSize: 13, weight: .medium)
    status.lineBreakMode = .byWordWrapping
    status.maximumNumberOfLines = 3
    status.preferredMaxLayoutWidth = 380
    setupButton.target = self
    setupButton.action = #selector(setupClicked)
    setupButton.bezelStyle = .rounded
    let check = NSButton(title: "Check again", target: self, action: #selector(checkClicked))
    check.bezelStyle = .rounded
    serverLine.textColor = .tertiaryLabelColor
    serverLine.font = .systemFont(ofSize: 11)

    let buttons = NSStackView(views: [setupButton, check])
    buttons.spacing = 8
    let stack = NSStackView(views: [title, intro, open, status, buttons, serverLine])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 14
    stack.edgeInsets = NSEdgeInsets(top: 22, left: 26, bottom: 22, right: 26)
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
    window.contentView = content
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  func refreshServer() {
    serverLine.stringValue = server.running ? "Claude helper running on this Mac (port \(PORT))." : "The Claude helper couldn't start. Quit and open the app again."
  }

  func refresh() {
    DispatchQueue.global().async {
      let s = claudeState()
      DispatchQueue.main.async { self.show(s) }
    }
  }

  func show(_ s: ClaudeState) {
    state = s
    // While he's setting up, keep the "follow the Terminal window" line.
    if poll != nil && s != .ready { refreshServer(); return }
    switch s {
    case .ready:
      status.stringValue = "✅ Claude is ready. The Tutor uses it on your Claude plan."
      setupButton.isHidden = true
      poll?.invalidate(); poll = nil
    case .missing:
      status.stringValue = "Claude Code isn't on this Mac yet. Click Set up Claude: a Terminal window installs it and opens your browser to sign in. You don't type anything."
      setupButton.isHidden = false
    case .signedOut:
      status.stringValue = "Claude Code is installed but not signed in. Click Set up Claude and sign in with your Claude account in the browser."
      setupButton.isHidden = false
    }
    refreshServer()
  }

  @objc func openClicked() { openYaver() }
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
