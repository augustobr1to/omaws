// What `omarchy plugin validate` checks, for CI machines without Omarchy.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.join(__dirname, "..")
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"))

test("manifest names a bar widget whose entry point exists", () => {
  assert.equal(manifest.schemaVersion, 1)
  assert.match(manifest.id, /^[a-z0-9]+\.[a-z0-9-]+$/)
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(manifest.kinds, ["bar-widget"])
  assert.ok(fs.existsSync(path.join(root, manifest.entryPoints.barWidget)))
})

test("the QML answers to the id in the manifest", () => {
  const panel = fs.readFileSync(path.join(root, "Panel.qml"), "utf8")
  assert.ok(panel.includes('moduleName: "' + manifest.id + '"'))
  assert.ok(panel.includes('ipcTarget: "' + manifest.id + '"'))
})

test("every setting has a default of an allowed value", () => {
  for (const field of manifest.barWidget.schema) {
    assert.ok(field.key in manifest.barWidget.defaults, field.key)
    assert.deepEqual(manifest.barWidget.defaults[field.key], field.defaultValue, field.key)
    if (field.type === "enum") assert.ok(field.options.includes(field.defaultValue), field.key)
  }
})

test("the changelog covers the manifest version", () => {
  const log = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8")
  assert.ok(log.includes("## " + manifest.version), "CHANGELOG.md has no entry for " + manifest.version)
})

test("no symlinks, which Omarchy refuses inside a plugin", () => {
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue
      const full = path.join(dir, entry.name)
      assert.ok(!entry.isSymbolicLink(), "symlink: " + full)
      if (entry.isDirectory()) walk(full)
    }
  }
  walk(root)
})
