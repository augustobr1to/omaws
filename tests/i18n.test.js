// Every string the QML asks for exists in English, and every translation
// only carries keys English has, with the same placeholders.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const root = path.join(__dirname, "..")
const load = (name) => JSON.parse(fs.readFileSync(path.join(root, "i18n", name), "utf8"))
const en = load("en.json")
const qml = fs.readdirSync(root).filter((f) => f.endsWith(".qml")).map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n")

// Keys built at run time, listed here because no literal names them.
const dynamic = [
  "status.copied", "status.pinned", "status.loggedOut",
  "kind.sso", "kind.login", "kind.role", "kind.process", "kind.static",
  "copy.export", "copy.name", "copy.account", "copy.arn", "copy.region",
  "error.expired", "error.nocreds", "error.network", "error.denied", "error.missing", "error.other"
]

const placeholders = (value) => {
  const text = typeof value === "string" ? value : value.other
  return [...new Set(text.match(/%\d/g) || [])].sort().join("")
}

test("every key the QML uses is in en.json", () => {
  const used = [...qml.matchAll(/strings\.tn?\("([^"]+)"[,)]/g)].map((m) => m[1])
  assert.ok(used.length > 20)
  for (const key of [...used, ...dynamic]) assert.ok(key in en, "missing in en.json: " + key)
})

test("en.json carries nothing the QML no longer uses", () => {
  for (const key of Object.keys(en)) {
    assert.ok(qml.includes('"' + key + '"') || dynamic.includes(key), "unused key: " + key)
  }
})

test("plural entries have the forms English needs", () => {
  for (const [key, value] of Object.entries(en)) {
    if (typeof value === "object") assert.deepEqual(Object.keys(value).sort(), ["one", "other"], key)
  }
})

for (const file of fs.readdirSync(path.join(root, "i18n")).filter((f) => f !== "en.json")) {
  test(file + " matches en.json", () => {
    const tr = load(file)
    for (const [key, value] of Object.entries(tr)) {
      assert.ok(key in en, file + " has a key en.json lacks: " + key)
      assert.equal(typeof value, typeof en[key], file + " " + key + " has the wrong shape")
      assert.equal(placeholders(value), placeholders(en[key]), file + " " + key + " placeholders differ")
    }
  })
}
