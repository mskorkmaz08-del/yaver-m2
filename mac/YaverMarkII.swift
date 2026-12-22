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
// newest build number (CFBundleVersion, the build server's run number). When it is
// newer, the zip downloads in the background and Yaver installs it by itself: a small
// script waits for the app to quit, swaps the app and reopens it a few seconds later.
// No downloads or buttons for Mustafa, ever. Every step goes to the app log.
let RELEASE = ProcessInfo.processInfo.environment["YAVER_UPDATE_URL"] ?? "https://github.com/mskorkmaz08-del/yaver-m2/releases/download/mac-latest/"
// The build server's tests run the app from a temp folder: don't move it to Applications.
let NO_MOVE = ProcessInfo.processInfo.environment["YAVER_NO_MOVE"] == "1"
let APP_NAME = "Yaver Mark II.app"

// An app's build number, from its Info.plist (0 when there is none or it isn't a number).
func buildOf(_ app: URL) -> Int {
  let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
  return Int((info?["CFBundleVersion"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
}
let BUILD: Int = buildOf(Bundle.main.bundleURL)

// All of the updater's state lives on the main thread.
final class Updater {
  var busy = false
  var ready: URL? = nil          // the new app, unpacked and checked, waiting to be installed
  var readyBuild = 0
  var lastCheck = Date.distantPast
  var retry: DispatchWorkItem?
  var onReady: ((Int) -> Void)?
  var onStatus: ((String) -> Void)?      // one short line for the app menu
  var onManual: ((String) -> Void)?      // the answer to "Check for Updates…"
  let defaults = UserDefaults.standard
  let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    // Never an old version.txt: no local cache, and ask GitHub's CDN for a fresh copy.
    c.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    c.urlCache = nil
    c.httpAdditionalHeaders = ["Cache-Control": "no-cache", "Pragma": "no-cache", "User-Agent": "YaverMarkII-Mac/\(BUILD)"]
    c.timeoutIntervalForRequest = 60
    c.timeoutIntervalForResource = 1800
    return URLSession(configuration: c)
  }()

  var appURL: URL { Bundle.main.bundleURL }

  // Where the new build goes: in place of this one if macOS lets the app replace
  // itself there; otherwise (opened from a read-only disk image, from a copy macOS
  // made of a downloaded app, or a folder he can't write) into Applications.
  var installTarget: URL {
    let fm = FileManager.default
    let parent = appURL.deletingLastPathComponent()
    let readOnly = (try? parent.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly ?? false
    if !appURL.path.contains("/AppTranslocation/") && !readOnly && fm.isWritableFile(atPath: parent.path) { return appURL }
    let system = URL(fileURLWithPath: "/Applications", isDirectory: true)
    let dir = fm.isWritableFile(atPath: system.path) ? system : home.appendingPathComponent("Applications", isDirectory: true)
    return dir.appendingPathComponent(APP_NAME)
  }

  // A build that failed to install three times isn't tried again by itself (no
  // restart loop); "Check for Updates…" tries again.
  var triedBuild: Int { defaults.integer(forKey: "updateTriedBuild") }
  var tries: Int { defaults.integer(forKey: "updateTries") }

  // Called once at launch: did the last install work?
  func launched() {
    if triedBuild > 0 {
      if BUILD >= triedBuild { log("update: now running build \(BUILD) (installed build \(triedBuild) after \(tries) tries)"); defaults.removeObject(forKey: "updateTriedBuild"); defaults.removeObject(forKey: "updateTries") }
      else { log("update: build \(triedBuild) didn't install (try \(tries)); still build \(BUILD)") }
    }
    try? FileManager.default.removeItem(at: supportDir.appendingPathComponent("update", isDirectory: true))
  }

  func check(manual: Bool = false, reason: String) {
    if let app = ready, FileManager.default.fileExists(atPath: app.path) { onReady?(readyBuild); return }
    ready = nil
    if busy { if manual { onManual?("Already checking for an update…") }; return }
    // Waking up, coming back to the app: at most one check every 2 minutes.
    if !manual && Date().timeIntervalSince(lastCheck) < 120 { return }
    busy = true
    lastCheck = Date()
    retry?.cancel(); retry = nil
    if manual { onStatus?("Checking for updates…") }
    // A new address each time, so no cache on the way can answer with an old number.
    let url = URL(string: RELEASE + "version.txt?t=\(Int(Date().timeIntervalSince1970))")!
    var req = URLRequest(url: url)
    req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
    session.dataTask(with: req) { data, resp, err in
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let text = String(data: data ?? Data(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      DispatchQueue.main.async { self.checked(text, code, err, manual: manual, reason: reason) }
    }.resume()
  }

  private func checked(_ text: String, _ code: Int, _ err: Error?, manual: Bool, reason: String) {
    let latest = Int(text) ?? 0
    var detail = "HTTP \(code)"
    if let err = err { detail += ", " + err.localizedDescription }
    if latest == 0 { detail += ", answer: " + String(text.prefix(40)) }
    log("update check (\(reason)): this build \(BUILD), latest \(latest) (\(detail))")
    guard code == 200, latest > 0 else {
      busy = false
      onStatus?("Couldn't check for updates · build \(BUILD)")
      if manual { onManual?("Couldn't reach the update server. Yaver tries again by itself.") }
      retryLater(180)
      return
    }
    guard latest > BUILD else {
      busy = false
      onStatus?("Up to date · build \(BUILD)")
      if manual { onManual?("Yaver Mark II is up to date (build \(BUILD)).") }
      return
    }
    if manual && triedBuild == latest { defaults.set(0, forKey: "updateTries") }
    if triedBuild == latest && tries >= 3 {
      busy = false
      log("update: build \(latest) failed to install \(tries) times; not trying again by itself (Check for Updates… tries again)")
      onStatus?("Build \(latest) didn't install · see Help › Show Log")
      return
    }
    onStatus?("Downloading build \(latest)…")
    if manual { onManual?("Downloading build \(latest)… Yaver restarts by itself when it's ready.") }
    download(latest, manual: manual)
  }

  private func retryLater(_ seconds: Double) {
    guard retry == nil else { return }
    let w = DispatchWorkItem { [weak self] in self?.retry = nil; self?.check(reason: "retry") }
    retry = w
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: w)
  }

  private func failed(_ why: String, manual: Bool) {
    busy = false
    log("update failed: \(why)")
    onStatus?("Update failed · trying again soon · build \(BUILD)")
    if manual { onManual?("The update didn't download (\(why)). Yaver tries again by itself.") }
    retryLater(300)
  }

  private func download(_ build: Int, manual: Bool) {
    let url = URL(string: RELEASE + "Yaver-Mark-II-Mac.zip?build=\(build)")!
    log("update: downloading \(url.absoluteString)")
    let started = Date()
    // Runs on the session's queue: the downloaded file is gone once this returns.
    session.downloadTask(with: url) { tmp, resp, err in
      let fm = FileManager.default
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      let fail = { (why: String) in DispatchQueue.main.async { self.failed(why, manual: manual) } }
      guard let tmp = tmp, code == 200 else { return fail("download: HTTP \(code) " + (err?.localizedDescription ?? "")) }
      let size = (try? fm.attributesOfItem(atPath: tmp.path)[.size] as? Int) ?? 0
      log("update: downloaded \(size / 1_000_000) MB in \(Int(Date().timeIntervalSince(started))) s from \(resp?.url?.host ?? "?")")
      let dir = supportDir.appendingPathComponent("update", isDirectory: true)
      try? fm.removeItem(at: dir)
      try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
      let zip = dir.appendingPathComponent("update.zip")
      do { try fm.moveItem(at: tmp, to: zip) } catch { return fail("keeping the download: \(error.localizedDescription)") }
      let r = run("/usr/bin/ditto", ["-x", "-k", zip.path, dir.path], timeout: 300)
      try? fm.removeItem(at: zip)
      guard r.status == 0 else { return fail("unzip: \(String(decoding: r.err, as: UTF8.self).prefix(200))") }
      let app = dir.appendingPathComponent(APP_NAME)
      let got = buildOf(app)
      guard fm.isExecutableFile(atPath: app.appendingPathComponent("Contents/MacOS/YaverMarkII").path) else { return fail("the zip holds no app") }
      // An older zip than version.txt promised (a cache on the way): wait and try again.
      guard got >= build else { return fail("the zip holds build \(got), not \(build)") }
      // Not "downloaded from the internet" (no Gatekeeper question), and the
      // signature still intact, or macOS would refuse to open it.
      _ = run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", app.path])
      _ = run("/usr/bin/xattr", ["-cr", app.path])
      let sig = run("/usr/bin/codesign", ["--verify", "--deep", app.path], timeout: 120)
      guard sig.status == 0 else { return fail("signature check: \(String(decoding: sig.err, as: UTF8.self).prefix(200))") }
      log("update: build \(got) unpacked and checked, ready to install")
      DispatchQueue.main.async { self.busy = false; self.ready = app; self.readyBuild = got; self.onReady?(got) }
    }.resume()
  }

  // Quit; a script waits for this copy to end, swaps in the new app and opens it.
  func install() {
    guard let new = ready else { return }
    let build = readyBuild
    let attempt = (triedBuild == build ? tries : 0) + 1
    defaults.set(build, forKey: "updateTriedBuild")
    defaults.set(attempt, forKey: "updateTries")
    let target = installTarget
    log("update: installing build \(build) at \(target.path) (now at \(appURL.path)), try \(tries)")
    onStatus?("Updating to build \(build)…")
    let script = supportDir.appendingPathComponent("install-update.sh")
    try? INSTALL_SCRIPT.write(to: script, atomically: true, encoding: .utf8)
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/bash")
    p.arguments = [script.path, "\(ProcessInfo.processInfo.processIdentifier)", new.path, target.path, appURL.path,
                   supportDir.appendingPathComponent("app.log").path, "\(build)"]
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { log("update: couldn't start the install script: \(error)"); ready = nil; return }
    NSApp.terminate(nil)
  }
}

// Swaps the app once it has quit. Arguments: pid, new app, where it goes, where the
// running copy is, the log, the build. The new app is copied next to where it goes,
// the old one renamed out of the way and the new one renamed in, so there is never a
// half-copied app; if that place refuses, it goes to ~/Applications instead (and the
// app opens the newest copy at launch). Then it opens whichever app it put in place.
let INSTALL_SCRIPT = """
#!/bin/bash
PID="$1"; NEW="$2"; TARGET="$3"; OLD="$4"; LOG="$5"; BUILD="$6"
trap '' HUP INT TERM
exec </dev/null >>"$LOG" 2>&1
say() { echo "$(date '+%Y-%m-%d %H:%M:%S %z') updater: $*"; }
say "build $BUILD: waiting for Yaver (pid $PID) to quit"
for i in $(seq 1 150); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
if kill -0 "$PID" 2>/dev/null; then say "still running after 30 s; stopping it"; kill -9 "$PID" 2>/dev/null; sleep 1; fi
NAME="$(basename "$TARGET")"
place() {
  local dest="$1" d stage trash
  d="$(dirname "$dest")"; stage="$d/.$NAME.new-$$"; trash="$d/.$NAME.old-$$"
  mkdir -p "$d" || return 1
  rm -rf "$stage"
  /usr/bin/ditto "$NEW" "$stage" || { say "couldn't copy the new app into $d"; rm -rf "$stage"; return 1; }
  /usr/bin/xattr -dr com.apple.quarantine "$stage" 2>/dev/null
  if [ -e "$dest" ] && ! mv "$dest" "$trash"; then say "couldn't move the old app aside in $d"; rm -rf "$stage"; return 1; fi
  if ! mv "$stage" "$dest"; then
    say "couldn't put the new app in $d"; rm -rf "$stage"; [ -e "$trash" ] && mv "$trash" "$dest"; return 1
  fi
  if [ -e "$trash" ]; then rm -rf "$trash" 2>/dev/null || mv "$trash" "$HOME/.Trash/$NAME.old-$$" 2>/dev/null || say "left $trash behind"; fi
  say "put build $BUILD at $dest"
}
FINAL="$TARGET"
if ! place "$TARGET"; then
  FINAL="$HOME/Applications/$NAME"
  if [ "$TARGET" = "$FINAL" ] || ! place "$FINAL"; then say "build $BUILD didn't install; reopening the old app"; FINAL="$OLD"; fi
fi
rm -rf "$NEW"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$FINAL" >/dev/null 2>&1
for i in 1 2 3 4 5; do
  if /usr/bin/open "$FINAL"; then say "opened $FINAL"; exit 0; fi
  sleep 2
done
say "couldn't open $FINAL"
"""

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
    <!doctype html><meta charset="utf-8"><body style="background:#000;color:#f1efe9;font:15px -apple-system,sans-serif;padding:48px;line-height:1.5">
    <h2 style="font-weight:800;letter-spacing:-.01em;border-left:3px solid #ff3b1f;padding-left:14px">\(esc(title))</h2><p>\(esc(detail))</p>
    <p><a href="yaver-retry:" style="color:#000;background:#f1efe9;padding:10px 20px;text-decoration:none;font-weight:700;text-transform:uppercase;letter-spacing:.08em;font-size:13px">Try again</a></p>
    <p style="color:#6d6a64;font-size:12px">If it keeps happening, send Claude a photo of this screen. Details: macOS \(ProcessInfo.processInfo.operatingSystemVersionString), build \(BUILD).</p>
    """
    web.loadHTMLString(html, baseURL: nil)
  }
  var onRetry: () -> Void = {}

  // A small note at the top of the page that goes away by itself (updates).
  func toast(_ text: String, seconds: Double = 6) {
    guard let data = try? JSONSerialization.data(withJSONObject: [text]), let arg = String(data: data, encoding: .utf8) else { return }
    let js = "(function(t){var d=document.getElementById('yaver-mac-note');if(!d){d=document.createElement('div');d.id='yaver-mac-note';d.style.cssText='position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;background:#000;color:#f1efe9;border:1px solid rgba(241,239,233,.25);border-left:3px solid #ff3b1f;padding:9px 16px;font:500 12px \"Space Grotesk\",-apple-system,sans-serif;letter-spacing:.08em;text-transform:uppercase;pointer-events:none';document.documentElement.appendChild(d)}d.textContent=t[0];clearTimeout(d._t);d._t=setTimeout(function(){d.remove()},\(Int(seconds * 1000)))})(\(arg))"
    web.evaluateJavaScript(js, completionHandler: nil)
  }
  // Shown once the page has loaded (e.g. "Updated to build N").
  var pendingToast: String? = nil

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
      let js = "(function(){var e=window.__yaverErrors||[];if(!e.length||document.getElementById('yaver-errs'))return;var d=document.createElement('div');d.id='yaver-errs';d.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#000;color:#f1efe9;border-bottom:2px solid #ff3b1f;font:12px -apple-system,sans-serif;padding:6px 12px;white-space:pre-wrap';d.textContent='Yaver hit an error (send Claude a photo of this): '+e.slice(0,4).join(' | ');d.onclick=function(){d.remove()};document.documentElement.appendChild(d)})()"
      if webView.url?.host == "127.0.0.1" { webView.evaluateJavaScript(js, completionHandler: nil) }
    }
    if let note = pendingToast, webView.url?.host == "127.0.0.1" {
      pendingToast = nil
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.toast(note, seconds: 7) }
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
  var updatesStarted = false
  let updateItem = NSMenuItem(title: "Build \(BUILD)", action: nil, keyEquivalent: "")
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

  // A newer copy in Applications (put there by an update that couldn't replace this
  // one)? Open that instead, so an old copy in the Dock or Downloads never wins.
  func openNewerCopy() -> Bool {
    if NO_MOVE { return false }
    let me = Bundle.main.bundleURL.standardizedFileURL.path
    for dir in ["/Applications", home.path + "/Applications"] {
      let other = URL(fileURLWithPath: dir, isDirectory: true).appendingPathComponent(APP_NAME)
      let b = buildOf(other)
      guard other.standardizedFileURL.path != me, b > BUILD else { continue }
      log("a newer copy (build \(b)) is at \(other.path); opening it instead")
      let p = Process()
      p.executableURL = URL(fileURLWithPath: "/bin/bash")
      p.arguments = ["-c", "sleep 1; open \"$0\"", other.path]
      try? p.run()
      return true
    }
    return false
  }

  // After an update, WebKit's cache of the app's files goes (old pages, scripts and
  // styles); the page's own data (localStorage, IndexedDB, downloaded models) stays.
  func clearWebCacheIfNew(then: @escaping () -> Void) {
    let last = UserDefaults.standard.integer(forKey: "lastRunBuild")
    UserDefaults.standard.set(BUILD, forKey: "lastRunBuild")
    guard last != BUILD else { return then() }
    if last != 0 { yaver.pendingToast = "Yaver Mark II updated · build \(BUILD)" }
    let types: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]
    WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: Date(timeIntervalSince1970: 0)) {
      log("build changed (\(last) → \(BUILD)): cleared the web cache")
      then()
    }
  }

  func applicationDidFinishLaunching(_ note: Notification) {
    log("start: build \(BUILD), macOS \(ProcessInfo.processInfo.operatingSystemVersionString), \(Bundle.main.bundlePath)")
    if openNewerCopy() { NSApp.terminate(nil); return }
    if moveToApplications() { NSApp.terminate(nil); return }
    updater.launched()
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
    clearWebCacheIfNew { [weak self] in self?.startServer() }
    yaver.show()
    refresh()
    startUpdates()
  }

  // Check right after opening, every 10 minutes, when the Mac wakes up and when he
  // comes back to the app. A new build installs by itself; nothing ever asks him.
  func startUpdates() {
    updater.onReady = { [weak self] b in self?.installNow(b) }
    updater.onStatus = { [weak self] msg in self?.updateItem.title = msg }
    updater.onManual = { [weak self] msg in self?.yaver.toast(msg) }
    updatesStarted = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.updater.check(reason: "launch") }
    updateTimer = Timer.scheduledTimer(withTimeInterval: 10 * 60, repeats: true) { [weak self] _ in self?.updater.check(reason: "timer") }
    updateTimer?.tolerance = 60
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
      DispatchQueue.main.asyncAfter(deadline: .now() + 20) { self?.updater.check(reason: "wake") }
    }
  }

  // Install at once: a short note on the page, then the app swaps itself and reopens.
  func installNow(_ build: Int) {
    log("update: build \(build) is ready; restarting into it")
    updateItem.title = "Updating to build \(build)…"
    yaver.toast("Updating to build \(build) · back in a few seconds", seconds: 30)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.updater.install() }
  }

  @objc func updatesClicked() { updater.check(manual: true, reason: "menu") }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { yaver.show() }
    return true
  }
  // Closing the window quits: Yaver and its Claude helper stop together.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationDidBecomeActive(_ note: Notification) {
    refresh()
    if updatesStarted { updater.check(reason: "active") }
  }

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
      updateItem,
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
