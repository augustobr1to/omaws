// Static checks on the QML, for rules a Node test can't reach by running it.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.join(__dirname, "..")
const panel = fs.readFileSync(path.join(root, "Panel.qml"), "utf8")
const service = fs.readFileSync(path.join(root, "Service.qml"), "utf8")

test("right-to-left: no layout depends on x positions", () => {
  assert.ok(!/actions\.x\s*-\s*x/.test(panel), "widths must not be computed from actions.x - x")
  assert.ok(!/^\s*x:\s/m.test(panel), "explicit x: ignores LayoutMirroring")
  const label = panel.slice(panel.indexOf("id: rowLabel"), panel.indexOf("id: rowValue"))
  assert.match(label, /anchors\.left:\s*parent\.left/, "the ValueRow label must be anchored so it mirrors")
  const icon = panel.slice(panel.indexOf("id: kindIcon"), panel.indexOf("id: nameText"))
  assert.match(icon, /anchors\.left:\s*parent\.left/, "the profile icon must be anchored so it mirrors")
})

test("every process has its own time limit", () => {
  assert.match(service, /id: whichWatchdog/)
  assert.match(service, /onRunningChanged: if \(running\) whichWatchdog\.restart\(\)/)
  assert.match(service, /id: actionWatchdog/)
  const worker = service.slice(service.indexOf("Instantiator {"))
  assert.match(worker, /property Timer watchdog: Timer/, "each STS worker needs its own watchdog")
  assert.match(worker, /watchdog\.restart\(\)/)
  assert.match(worker, /watchdog\.stop\(\)/)
  assert.ok(!/checkWatchdog/.test(service), "a shared watchdog restarted by every job never fires during a sweep")
})

test("user-facing errors are translated, not English literals", () => {
  assert.ok(!/lastError = "aws sso logout timed out"/.test(service))
  assert.match(panel, /strings\.t\("error\.logoutTimeout"\)/)
})

test("config reads are bounded, queued, and keep the last good text on timeout", () => {
  const reader = fs.readFileSync(path.join(__dirname, "..", "BoundedRead.qml"), "utf8")
  assert.match(reader, /if \(_busy\) \{ _pending = true; return \}/)
  assert.match(reader, /if \(_timedOut\) \{ _cutShort\(\); return \}/)
  assert.match(reader, /readonly property bool complete: loaded && _ok && !_busy && !_pending/)
  assert.match(reader, /if \(_code !== 0 \|\| _out\.length > 1048576\) _done\("", true\)/)
  assert.match(reader, /Model\.configReadable\(text\)/)
  const service = fs.readFileSync(path.join(__dirname, "..", "Service.qml"), "utf8")
  assert.match(service, /readCommand: function\(p\) \{ return Model\.credentialsReadCommand\(p\) \}/)
  assert.match(service, /function firstCheck\(\)/)
  assert.match(service, /Model\.parseConfig\(configText, credentialsRead\.text, filesComplete\)/)
  assert.match(service, /filesComplete: configRead\.complete && credentialsRead\.complete/)
  assert.ok(!/readConfig\(\); autoCheck\(pinned\)/.test(service), "the panel-open check must wait for the re-read")
  assert.ok(!/triggeredOnStart: true\n    onTriggered: root\.autoCheck/.test(service))
})
