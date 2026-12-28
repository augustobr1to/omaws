import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model

// Reads ~/.aws/config (or $AWS_CONFIG_FILE) as it changes, and asks STS who
// each profile is. Every command goes in as an argv list, never through a
// shell. Omaws reads ~/.aws/credentials only through a filter that keeps
// every secret in the file (Model.credentialsReadCommand), never reads the
// SSO token cache, and never asks the AWS CLI to print credentials.
//
// Network: `aws sts get-caller-identity` is the only call that leaves the
// machine. It runs for the bar's profile every checkIntervalMin (default 15,
// 0 turns it off), when the panel opens, and for any profile on request.
// The unattended checks fail closed (see Model.autoCheckable): they run only
// for SSO and `aws login` profiles and for plain-key profiles, and only when
// both files were read whole and every line of the profile was understood.
// A role, a credential_process, an MFA prompt, or anything Omaws can't
// classify for certain is checked only when asked, since checking it may
// run a program or make an AssumeRole call.
//
// The config is read only after `stat` says it is a regular file of at most
// 1 MiB, and then through `head -c`, so a FIFO, a device or a huge file can't
// block the shell.
Item {
  id: root
  visible: false

  property var settings: ({})
  property bool panelOpen: false
  // "connected", "expired", "large" or "empty": show canned data, run nothing.
  property string demo: ""
  readonly property bool demoing: demo !== ""

  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string configPath: {
    var path = Quickshell.env("AWS_CONFIG_FILE") || (home + "/.aws/config")
    return path.charAt(0) === "/" ? path : home + "/" + path
  }
  // The credentials file is read only through a filter that keeps secrets
  // in the file (Model.credentialsReadCommand).
  readonly property string credentialsPath: {
    var path = Quickshell.env("AWS_SHARED_CREDENTIALS_FILE") || (home + "/.aws/credentials")
    return path.charAt(0) === "/" ? path : home + "/" + path
  }
  readonly property string envProfile: Quickshell.env("AWS_PROFILE") || ""
  readonly property string userShell: Quickshell.env("SHELL") || "bash"
  readonly property int checkInterval: {
    var m = Number(settings && settings.checkIntervalMin)
    return isFinite(m) && m >= 0 ? Math.min(1440, m) * 60000 : 15 * 60000
  }

  property bool installed: true
  // Nothing runs until `which` has answered, so a missing CLI never gets spawned.
  property bool probed: false
  // The config as last read, and whether it was skipped as unreadable.
  readonly property string configText: configRead.text
  readonly property bool configSkipped: configRead.skipped
  // While either file is being read, or after a read failed, every profile
  // is ambiguous and nothing is checked unattended.
  readonly property bool filesComplete: configRead.complete && credentialsRead.complete
  readonly property var profiles: demoing ? Model.parseConfig(Model.demo(demo).config, "", true) : Model.parseConfig(configText, credentialsRead.text, filesComplete)
  // The first unattended check waits for both files and the `which` probe,
  // so the profile it checks is the real one and correctly classified.
  property bool _firstCheckDone: false
  // The panel opened: check the bar's profile once the re-read has settled.
  property bool _checkAfterRead: false
  readonly property var pinned: Model.pickProfile(profiles, demoing ? Model.demo(demo).pinned : String((settings && settings.profile) || ""), envProfile)

  // Identity by profile name ({ok, account, arn, principal}), the reason the
  // last check failed by name ("expired", "denied", ...), and what's in flight.
  property var identities: ({})
  property var errors: ({})
  property var checking: ({})
  property var _queue: []
  property bool sweeping: false
  property string lastError: ""
  property string flashKey: ""
  readonly property bool busy: actionProc.running

  readonly property bool pinnedExpired: pinned !== null && errors[pinned.name] === "expired"

  function flash(key) {
    flashKey = key
    flashTimer.restart()
  }

  function applyDemo() {
    if (demo === "") {
      identities = ({})
      errors = ({})
      checking = ({})
      Qt.callLater(function() { root.autoCheck(root.pinned) })
      return
    }
    var canned = Model.demo(demo)
    identities = canned.identities
    errors = canned.errors
    checking = ({})
    _queue = []
  }

  function setIn(map, key, value) {
    var next = {}
    for (var k in map) if (k !== key) next[k] = map[k]
    if (value !== undefined) next[key] = value
    return next
  }

  function enqueue(profile, front) {
    var command = Model.identityCommand(profile)
    if (demoing || !probed || !installed || command.length === 0 || checking[profile.name] === true) return false
    var queue = _queue.slice()
    if (front) queue.unshift({ name: profile.name, command: command })
    else queue.push({ name: profile.name, command: command })
    _queue = queue
    checking = setIn(checking, profile.name, true)
    return true
  }

  function check(profile) {
    if (profile && enqueue(profile, true)) pump()
  }

  // A check nobody asked for: only for profiles that are safe to check
  // unattended.
  function autoCheck(profile) {
    if (profile && profile.autoCheck) check(profile)
  }

  function readConfig() {
    if (demoing) return
    configRead.read()
    credentialsRead.read()
  }

  function readFinished() {
    firstCheck()
    if (!_checkAfterRead || configRead.busy || credentialsRead.busy) return
    _checkAfterRead = false
    autoCheck(pinned)
  }

  function firstCheck() {
    if (_firstCheckDone || demoing || !probed || !installed || !configRead.loaded || !credentialsRead.loaded) return
    _firstCheckDone = true
    autoCheck(pinned)
  }

  // Every usable profile, three at a time.
  function checkAll() {
    if (demoing || sweeping) return
    var queued = 0
    for (var i = 0; i < profiles.length && queued < 60; i++) if (enqueue(profiles[i], false)) queued++
    if (queued === 0) return
    sweeping = true
    pump()
  }

  function pump() {
    for (var i = 0; i < checkers.count; i++) {
      if (_queue.length === 0) break
      var worker = checkers.objectAt(i)
      if (!worker || worker.busy) continue
      var queue = _queue.slice()
      var job = queue.shift()
      _queue = queue
      worker.start(job.name, job.command)
    }
  }

  function checked(name, exitCode, stdout, stderr) {
    var identity = Model.parseIdentity(stdout)
    if (exitCode === 0 && identity.ok) {
      identities = setIn(identities, name, identity)
      errors = setIn(errors, name, undefined)
    } else {
      identities = setIn(identities, name, undefined)
      errors = setIn(errors, name, Model.classifyError(stderr))
    }
    checking = setIn(checking, name, undefined)
    pump()
    if (sweeping && Object.keys(checking).length === 0) sweeping = false
  }

  function login(profile) {
    var command = Model.loginCommand(profile)
    if (demoing || command.length === 0) return false
    Quickshell.execDetached(command)
    // The login finishes in the terminal; check again once it has had time.
    afterLogin.profileName = profile.name
    afterLogin.restart()
    return true
  }

  function logout() {
    if (demoing || actionProc.running) return
    actionProc.command = Model.logoutCommand()
    actionProc.running = true
  }

  function openShell(profile) {
    var command = Model.shellCommand(profile, userShell)
    if (!demoing && command.length > 0) Quickshell.execDetached(command)
  }

  function openConsole(profile) {
    var url = Model.consoleUrl(profile)
    if (!demoing && url !== "") Quickshell.execDetached(["xdg-open", url])
  }

  function copy(text) {
    var value = String(text || "")
    if (value === "") return false
    if (!demoing) Quickshell.execDetached(["wl-copy", "--", value])
    flash("copied")
    return true
  }

  onDemoChanged: applyDemo()
  onPanelOpenChanged: if (panelOpen && !demoing) { _checkAfterRead = true; readConfig() }
  Component.onCompleted: { if (demoing) applyDemo(); else readConfig() }

  // Only watch: they never read a file themselves (that's the two bounded
  // reads below), so a change just triggers a bounded read.
  FileView {
    path: root.configPath
    watchChanges: true
    preload: false
    printErrors: false
    blockAllReads: true
    onFileChanged: configRead.read()
  }

  FileView {
    path: root.credentialsPath
    watchChanges: true
    preload: false
    printErrors: false
    blockAllReads: true
    onFileChanged: credentialsRead.read()
  }

  BoundedRead {
    id: configRead
    path: root.configPath
    onFinished: root.readFinished()
  }

  BoundedRead {
    id: credentialsRead
    path: root.credentialsPath
    readCommand: function(p) { return Model.credentialsReadCommand(p) }
    onFinished: root.readFinished()
  }

  // The bar's profile, checked now and then so an expired SSO session shows
  // on the icon before the next command fails.
  Timer {
    interval: Math.max(60000, root.checkInterval)
    running: !root.demoing && root.probed && root.installed && root.checkInterval > 0
    repeat: true
    // The first check is firstCheck(), once the config has loaded.
    onTriggered: root.autoCheck(root.pinned)
  }

  Timer {
    id: afterLogin
    property string profileName: ""
    interval: 20000
    repeat: true
    property int tries: 0
    onRunningChanged: if (running) tries = 0
    onTriggered: {
      tries++
      for (var i = 0; i < root.profiles.length; i++) if (root.profiles[i].name === profileName) root.check(root.profiles[i])
      if (tries >= 6 || (root.identities[profileName] && root.identities[profileName].ok)) stop()
    }
  }

  Timer {
    id: flashTimer
    interval: 2200
    onTriggered: root.flashKey = ""
  }

  Process {
    id: whichProc
    workingDirectory: root.home
    command: ["which", "aws"]
    running: true
    onRunningChanged: if (running) whichWatchdog.restart(); else whichWatchdog.stop()
    onExited: function(exitCode) {
      root.probed = true
      if (root.demoing) return
      root.installed = exitCode === 0
      root.firstCheck()
    }
  }

  Process {
    id: actionProc
    workingDirectory: root.home
    onRunningChanged: if (running) actionWatchdog.restart(); else actionWatchdog.stop()
    stderr: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.lastError = String(text || "").trim().split("\n")[0].slice(0, 200)
    }
    onExited: function(exitCode) {
      if (exitCode === 0) {
        root.lastError = ""
        root.flash("loggedOut")
        // Every SSO profile is now signed out.
        var next = {}
        for (var k in root.identities) next[k] = root.identities[k]
        var errs = {}
        for (var e in root.errors) errs[e] = root.errors[e]
        for (var i = 0; i < root.profiles.length; i++) {
          if (root.profiles[i].kind !== "sso") continue
          delete next[root.profiles[i].name]
          errs[root.profiles[i].name] = "expired"
        }
        root.identities = next
        root.errors = errs
      }
    }
  }

  // `which` answers at once; one that hangs must not leave the probe open.
  Timer {
    id: whichWatchdog
    interval: 5000
    onTriggered: if (whichProc.running) whichProc.running = false
  }

  // `aws sso logout` is local; one that hangs would keep the button dead.
  Timer {
    id: actionWatchdog
    interval: 15000
    onTriggered: if (actionProc.running) { actionProc.running = false; root.lastError = "logoutTimeout" }
  }

  Instantiator {
    id: checkers
    model: 3
    delegate: Process {
      id: worker
      workingDirectory: root.home
      property string target: ""
      // Set when the watchdog gave up on this job. The slot stays busy until
      // the killed process has really exited, so its late signals can't be
      // taken for the next job's.
      property bool abandoned: false
      property bool busy: false
      property bool gotExit: false
      property int gotStreams: 0
      property int code: -1
      property string out: ""
      property string err: ""

      function start(name, command) {
        target = name
        busy = true
        abandoned = false
        gotExit = false
        gotStreams = 0
        out = ""
        err = ""
        worker.command = command
        worker.running = true
        watchdog.restart()
      }

      function settle() {
        if (!busy || !gotExit || gotStreams < 2) return
        busy = false
        watchdog.stop()
        if (abandoned) root.checked(target, 1, "", "timed out")
        else root.checked(target, code, out, err)
      }

      function abandon() {
        if (!busy || abandoned) return
        abandoned = true
        if (running) running = false
      }

      // Each worker has its own clock. STS answers in a second or two; a job
      // still running well past that is given up, whatever the others do.
      property Timer watchdog: Timer {
        interval: 30000
        onTriggered: worker.abandon()
      }

      stdout: StdioCollector {
        waitForEnd: true
        onStreamFinished: { worker.out = String(text || "").slice(0, 8192); worker.gotStreams++; worker.settle() }
      }
      stderr: StdioCollector {
        waitForEnd: true
        onStreamFinished: { worker.err = String(text || "").slice(0, 4096); worker.gotStreams++; worker.settle() }
      }
      onExited: function(exitCode) {
        code = exitCode
        gotExit = true
        settle()
      }
    }
  }
}
