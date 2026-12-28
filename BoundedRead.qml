import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model

// Reads one small local file in two bounded steps: `stat` first, so a FIFO,
// a device or a file over 1 MiB is never opened, then `readCommand` (the
// whole file by default). A watchdog bounds both steps.
//
// - A change that arrives while a read runs queues exactly one more read.
// - A read the watchdog stops keeps the previous good text rather than
//   publishing a partial one.
// - `loaded` turns true after the first read that finished, found or not.
// - `complete` is true only while no read is running or queued and the last
//   one read the whole file (or found none): not skipped, not cut short by
//   the watchdog, and the reading command exited 0. Unattended checks rely
//   on it, so anything less fails closed.
Item {
  id: reader
  visible: false

  property string path: ""
  property var readCommand: function(p) { return ["head", "-c", "1048577", "--", p] }
  property int timeoutMs: 5000
  // The last good read, and whether the file was skipped as unreadable.
  property string text: ""
  property bool skipped: false
  property bool loaded: false
  readonly property bool complete: loaded && _ok && !_busy && !_pending
  readonly property bool busy: _busy || _pending
  // Emitted whenever a read ends, including one the watchdog stopped.
  signal finished()

  readonly property string _home: Quickshell.env("HOME") || "/"
  property bool _pending: false
  property bool _timedOut: false
  property bool _busy: false
  property bool _ok: false
  property int _code: 0
  property bool _gotExit: false
  property bool _gotStream: false
  property string _out: ""

  function read() {
    if (_busy) { _pending = true; return }
    var command = Model.statCommand(path)
    if (command.length === 0) { _done("", false); return }
    _busy = true
    _timedOut = false
    statProc.command = command
    statProc.running = true
    watchdog.restart()
  }

  function _done(value, skip) {
    watchdog.stop()
    text = value
    skipped = skip
    loaded = true
    _ok = !skip
    _busy = false
    finished()
    _again()
  }

  // A read that was cut short publishes nothing and is not complete.
  function _cutShort() {
    _ok = false
    _busy = false
    finished()
    _again()
  }

  function _settle() {
    if (!_gotExit || !_gotStream) return
    if (_timedOut) { _cutShort(); return }
    // A failed command (unreadable file, a sed error) counts as skipped.
    if (_code !== 0 || _out.length > 1048576) _done("", true)
    else _done(_out, false)
  }

  // A queued read runs now.
  function _again() {
    if (!_pending) return
    _pending = false
    Qt.callLater(read)
  }

  Process {
    id: statProc
    workingDirectory: reader._home
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        if (reader._timedOut) { reader._cutShort(); return }
        if (Model.configReadable(text)) {
          reader._gotExit = false
          reader._gotStream = false
          reader._out = ""
          readProc.command = reader.readCommand(reader.path)
          readProc.running = true
          watchdog.restart()
        } else {
          // Missing (no output), or not a regular file, or over 1 MiB.
          reader._done("", String(text || "").trim() !== "")
        }
      }
    }
  }

  Process {
    id: readProc
    workingDirectory: reader._home
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        reader._out = String(text || "")
        reader._gotStream = true
        reader._settle()
      }
    }
    onExited: function(exitCode) {
      reader._code = exitCode
      reader._gotExit = true
      reader._settle()
    }
  }

  Timer {
    id: watchdog
    interval: reader.timeoutMs
    onTriggered: {
      reader._timedOut = true
      var stopped = statProc.running || readProc.running
      if (statProc.running) statProc.running = false
      if (readProc.running) readProc.running = false
      // Nothing left to report back (a command that never started): end here.
      if (!stopped) reader._cutShort()
    }
  }
}
