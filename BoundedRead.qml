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
  signal finished()

  readonly property string _home: Quickshell.env("HOME") || "/"
  property bool _pending: false
  property bool _timedOut: false

  function read() {
    if (statProc.running || readProc.running) { _pending = true; return }
    var command = Model.statCommand(path)
    if (command.length === 0) { _done("", false); return }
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
    finished()
    _again()
  }

  // A read that was cut short publishes nothing; a queued one runs now.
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
        if (reader._timedOut) { reader._again(); return }
        if (Model.configReadable(text)) {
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
        if (reader._timedOut) { reader._again(); return }
        var t = String(text || "")
        if (t.length > 1048576) reader._done("", true)
        else reader._done(t, false)
      }
    }
  }

  Timer {
    id: watchdog
    interval: reader.timeoutMs
    onTriggered: {
      reader._timedOut = true
      if (statProc.running) statProc.running = false
      if (readProc.running) readProc.running = false
    }
  }
}
