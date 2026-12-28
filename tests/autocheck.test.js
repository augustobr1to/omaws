// Unattended checks fail closed: a profile is checked with nobody asking only
// on positive proof that its credentials come from the CLI's token cache or
// from plain keys, with every line of every section involved understood.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")
const { spawnSync } = require("node:child_process")

const source = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8").replace(/^\.pragma library\s*/, "")
const sandbox = { module: { exports: {} } }
vm.runInNewContext(source, sandbox)
const M = sandbox.module.exports

const SESSION = "[sso-session acme]\nsso_start_url = https://example.awsapps.com/start\nsso_region = us-east-1\n"
// Fake values only.
const CREDS = "[default]\naws_access_key_id = AKIAFAKEFAKEFAKE\naws_secret_access_key = fakeSECRETfake/fake+fake\n"

const auto = (config, creds = CREDS, complete = true) =>
  Object.fromEntries(M.parseConfig(config, creds, complete).map((p) => [p.name, p.autoCheck]))

// The credentials file as Omaws sees it: through the real sed filter.
function filtered(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omaws-test-"))
  try {
    const file = path.join(dir, "credentials")
    fs.writeFileSync(file, text)
    const [cmd, ...args] = M.credentialsReadCommand(file)
    const run = spawnSync(cmd, args, { encoding: "latin1" })
    assert.equal(run.status, 0, run.stderr)
    return run.stdout
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test("sso, login and a clean static profile are checked unattended", () => {
  const config = "[default]\nregion = us-east-1\noutput = json\n" + SESSION +
    "[profile sso]\nsso_session = acme\nsso_account_id = 111122223333\nsso_role_name = ReadOnly\n" +
    "[profile console]\nlogin_session = arn:aws:iam::123456789012:root\nregion = us-east-1\n"
  assert.deepEqual(auto(config), { default: true, sso: true, console: true })
  assert.deepEqual(auto(config, filtered(CREDS)), { default: true, sso: true, console: true })
})

test("an indented credential_process under a profile is not checked unattended", () => {
  const config = "[default]\nregion = us-east-1\n  credential_process = /opt/bin/creds\n"
  assert.equal(auto(config).default, false)
  const creds = CREDS + "  credential_process = /opt/bin/creds\n"
  assert.equal(auto("[default]\nregion = us-east-1\n", creds).default, false)
  assert.equal(auto("[default]\nregion = us-east-1\n", filtered(creds)).default, false)
  const sso = SESSION + "[profile sso]\nsso_session = acme\n\tcredential_process = /opt/bin/creds\n"
  assert.equal(auto(sso).sso, false)
})

test("an over-long line in the section is not understood", () => {
  const long = "region = us-east-1" + " ".repeat(5000) + "credential_process = x\n"
  assert.equal(auto("[default]\n" + long).default, false)
  assert.equal(auto("[default]\nregion = us-east-1\n", filtered(CREDS + long)).default, false)
  assert.equal(auto(SESSION + "[profile sso]\nsso_session = acme\n" + long).sso, false)
})

test("an unknown key, a key: value line, or a key set twice is not understood", () => {
  for (const line of ["credential_procesz = /bin/x", "credential_process: /bin/x", "Credential Process = /bin/x", "s3 =", "aws_secret_access_key", "aws_access_key_id = AKIAOTHER"]) {
    assert.equal(auto("[default]\nregion = us-east-1\naws_access_key_id = AKIAFAKE\n" + line + "\n", "").default, false, line)
    assert.equal(auto("[default]\nregion = us-east-1\n", filtered(CREDS + line + "\n")).default, false, line)
  }
  assert.equal(auto("[default]\nregion = us-east-1\nREGION = us-east-2\n").default, false, "a key set twice")
  // Keys on the allowlist are fine, in either file and in any case.
  assert.equal(auto("[default]\nRegion = us-east-1\ncli_pager =\nretry_mode = standard\n").default, true)
})

test("a credential provider in either file keeps the profile on request only", () => {
  for (const line of ["credential_process = /bin/x", "role_arn = arn:aws:iam::123456789012:role/r", "mfa_serial = arn:aws:iam::123456789012:mfa/a", "credential_source = Environment", "web_identity_token_file = /tmp/t"]) {
    assert.equal(auto("[default]\n" + line + "\n").default, false, line)
    assert.equal(auto("[default]\nregion = us-east-1\n", filtered(CREDS + line + "\n")).default, false, line)
    // Even next to SSO settings: the AWS CLI may prefer the role or the program.
    assert.equal(auto(SESSION + "[profile sso]\nsso_session = acme\n", filtered("[sso]\n" + line + "\n")).sso, false, line)
  }
})

test("a credentials file not read completely leaves no profile checked unattended", () => {
  const config = "[default]\nregion = us-east-1\n" + SESSION + "[profile sso]\nsso_session = acme\n"
  // Truncated, unreadable, timed out, too big: BoundedRead reports it as not complete.
  assert.deepEqual(auto(config, "", false), { default: false, sso: false })
  assert.deepEqual(auto(config, CREDS.slice(0, 20), false), { default: false, sso: false })
  assert.ok(M.parseConfig(config, CREDS).every((p) => !p.autoCheck), "completeness must be stated")
  // A line before any section, which the AWS CLI rejects.
  assert.deepEqual(auto(config, "aws_access_key_id=\n" + CREDS), { default: false, sso: false })
})

test("a static profile needs proof of plain keys", () => {
  assert.equal(auto("[default]\nregion = us-east-1\n", "").default, false)
  assert.equal(auto("[default]\nregion = us-east-1\naws_access_key_id = AKIAFAKE\n", "").default, true)
})

test("a chain through an ambiguous source_profile is not checked unattended", () => {
  const base = "[profile base]\nregion = us-east-1\n"
  const leaf = "[profile leaf]\nsource_profile = base\n"
  const creds = "[base]\naws_access_key_id=\n[leaf]\naws_access_key_id=\n"
  assert.deepEqual(auto(base + leaf, creds), { base: true, leaf: true })
  assert.deepEqual(auto(base + "  credential_process = /bin/x\n" + leaf, creds), { base: false, leaf: false })
  assert.deepEqual(auto(base + leaf, creds + "[base]\naws_access_key_id=\n"), { base: false, leaf: false })
  assert.equal(auto(leaf, creds).leaf, false, "a missing source_profile")
  assert.equal(auto(base + "[profile leaf]\nsource_profile = $(x)\n", creds).leaf, false, "an unusable source_profile")
})

test("a missing or ambiguous sso-session is not checked unattended", () => {
  const profile = "[profile sso]\nsso_session = acme\n"
  assert.equal(auto(profile).sso, false)
  assert.equal(auto(SESSION + "  extra = x\n" + profile).sso, false)
  assert.equal(auto(SESSION + SESSION + profile).sso, false)
  assert.equal(auto("[ profile sso ]\nsso_start_url = https://example.awsapps.com/start\n").sso, false)
})

test("the sed filter prints headers and key names, never values", () => {
  const secret = "fakeSECRETfake"
  const text = [
    "# a comment " + secret, "", "[default]", "aws_access_key_id = AKIA" + secret, "aws_secret_access_key=" + secret,
    "aws_session_token = " + secret + "\r", "credential_process = /bin/x --key " + secret, "  " + secret, "\t" + secret,
    secret, "x:" + secret, "source_profile = base", "source_profile = $(" + secret + ")",
    "aws_secret_access_key = abc\xff" + secret, "[profile p] = " + secret, "region=" + "a".repeat(5000) + secret,
    " [indented]", "[" + "h".repeat(300) + "]"
  ].join("\n") + "\n"
  const out = filtered(text)
  assert.ok(!out.includes(secret), out)
  assert.ok(!out.includes("AKIA"))
  assert.deepEqual(out.split("\n").filter(Boolean), [
    "[default]", "aws_access_key_id=", "aws_secret_access_key=", "aws_session_token=", "credential_process=",
    "?", "?", "?", "?", "source_profile=base", "source_profile=", "aws_secret_access_key=", "?", "?", "?", "?"
  ])
  assert.equal(M.parseCredentials(out).profiles.default.ambiguous, true)
})
