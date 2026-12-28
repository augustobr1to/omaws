// Run with: node --test tests/*.test.js
// Loads Model.js the way QML would, minus the `.pragma library` line.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const source = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8").replace(/^\.pragma library\s*/, "")
const sandbox = { module: { exports: {} } }
vm.runInNewContext(source, sandbox)
const M = sandbox.module.exports
const plain = (v) => JSON.parse(JSON.stringify(v))

const CONFIG = `
# a comment
[default]
region = us-east-1
output = json

[sso-session acme]
sso_start_url = https://example.awsapps.com/start
sso_region = us-east-1
sso_registration_scopes = sso:account:access

[profile prod]
sso_session = acme
sso_account_id = 111122223333
sso_role_name = AdministratorAccess
region = sa-east-1 ; trailing comment
s3 =
  max_concurrent_requests = 20

[profile legacy]
sso_start_url = https://legacy.awsapps.com/start
sso_region = us-west-2
sso_account_id = 444455556666
sso_role_name = ReadOnly

[profile deployer]
role_arn = arn:aws:iam::777788889999:role/deployer
source_profile = default

[profile tool]
credential_process = /opt/bin/creds --user ada

[services local]
s3 =
  endpoint_url = http://localhost:4566
`

test("config: profiles, kinds, sessions, and nothing else", () => {
  const profiles = M.parseConfig(CONFIG)
  assert.deepEqual([...profiles.map((p) => p.name)], ["default", "prod", "legacy", "deployer", "tool"])
  const by = Object.fromEntries(profiles.map((p) => [p.name, p]))
  assert.equal(by.default.kind, "static")
  assert.equal(by.default.region, "us-east-1")
  assert.equal(by.prod.kind, "sso")
  assert.equal(by.prod.account, "111122223333")
  assert.equal(by.prod.role, "AdministratorAccess")
  assert.equal(by.prod.region, "sa-east-1")
  assert.equal(by.prod.startUrl, "https://example.awsapps.com/start")
  assert.equal(by.prod.ssoRegion, "us-east-1")
  assert.equal(by.legacy.kind, "sso")
  assert.equal(by.legacy.startUrl, "https://legacy.awsapps.com/start")
  assert.equal(by.deployer.kind, "role")
  assert.equal(by.deployer.account, "777788889999")
  assert.equal(by.deployer.role, "deployer")
  assert.equal(by.tool.kind, "process")
})

test("config: a profile defined twice keeps its last definition", () => {
  const p = M.parseConfig("[profile a]\nregion = us-east-1\n[profile a]\nregion = eu-west-1")
  assert.equal(p.length, 1)
  assert.equal(p[0].region, "eu-west-1")
  assert.equal(p[0].ambiguous, true)
  assert.equal(p[0].autoCheck, false)
})

test("config: hostile values stay out of commands and URLs", () => {
  const p = M.parseConfig([
    "[profile -oops]", "region = $(id)",
    "[profile <img src=x>]", "sso_start_url = javascript:alert(1)", "sso_session = x",
    "[profile ok]", "sso_start_url = https://evil.example/start?x=$(id)", "sso_account_id = 12; rm"
  ].join("\n"))
  const by = Object.fromEntries(p.map((x) => [x.name, x]))
  assert.equal(by["-oops"].usable, false)
  assert.equal(by["-oops"].region, "")
  assert.equal(by["<img src=x>"].usable, false)
  assert.equal(by["<img src=x>"].startUrl, "")
  assert.equal(by.ok.startUrl, "")
  assert.equal(by.ok.account, "")
  assert.deepEqual([...M.identityCommand(by["-oops"])], [])
  assert.deepEqual([...M.shellCommand(by["<img src=x>"], "/bin/zsh")], [])
})

test("config: empty and garbage", () => {
  assert.equal(M.parseConfig("").length, 0)
  assert.equal(M.parseConfig("region = x\n[[[").length, 0)
})

test("identity", () => {
  const id = M.parseIdentity(JSON.stringify({ UserId: "AROA:ada", Account: "111122223333", Arn: "arn:aws:sts::111122223333:assumed-role/Admin/ada" }))
  assert.deepEqual(plain(id), { ok: true, account: "111122223333", arn: "arn:aws:sts::111122223333:assumed-role/Admin/ada", principal: "assumed-role/Admin/ada" })
  assert.equal(M.parseIdentity('{"Account":"x","Arn":"<b>"}').ok, false)
  assert.equal(M.parseIdentity("nope").ok, false)
})

test("errors are classified by what fixes them", () => {
  assert.equal(M.classifyError("Error when retrieving token from sso: Token has expired and refresh failed"), "expired")
  assert.equal(M.classifyError("An error occurred (UnauthorizedSSOTokenError) ..."), "expired")
  assert.equal(M.classifyError("Error loading SSO Token: Token for x does not exist"), "expired")
  assert.equal(M.classifyError("Unable to locate credentials. You can configure credentials by running \"aws configure\"."), "nocreds")
  assert.equal(M.classifyError("Could not connect to the endpoint URL: \"https://sts.amazonaws.com/\""), "network")
  assert.equal(M.classifyError("An error occurred (AccessDenied) when calling the AssumeRole operation"), "denied")
  assert.equal(M.classifyError("The config profile (x) could not be found"), "missing")
  assert.equal(M.classifyError("something else"), "other")
})

test("commands are argv lists, and the login script takes the name as an argument", () => {
  const prod = M.parseConfig(CONFIG).find((p) => p.name === "prod")
  assert.deepEqual([...M.identityCommand(prod)], ["aws", "sts", "get-caller-identity", "--profile", "prod", "--output", "json"])
  assert.deepEqual([...M.identityCommand("prod")], ["aws", "sts", "get-caller-identity", "--profile", "prod", "--output", "json"])
  const login = [...M.loginCommand(prod)]
  assert.equal(login[0], "omarchy-launch-tui")
  assert.ok(!login[4].includes("prod"))
  assert.equal(login[login.length - 1], "prod")
  assert.deepEqual([...M.loginCommand({ name: "x", kind: "static" })], [])
  assert.deepEqual([...M.logoutCommand()], ["aws", "sso", "logout"])
  assert.deepEqual([...M.shellCommand(prod, "/usr/bin/zsh")], ["omarchy-launch-tui", "--title=aws prod", "env", "AWS_PROFILE=prod", "AWS_REGION=sa-east-1", "/usr/bin/zsh"])
  assert.equal([...M.shellCommand(prod, "zsh; rm -rf ~")].pop(), "bash")
  assert.equal([...M.shellCommand(prod, "/../../x")].pop(), "bash")
})

test("console: the SSO portal, else the console in the profile's region", () => {
  const profiles = M.parseConfig(CONFIG)
  assert.equal(M.consoleUrl(profiles.find((p) => p.name === "prod")), "https://example.awsapps.com/start")
  assert.equal(M.consoleUrl(profiles.find((p) => p.name === "default")), "https://console.aws.amazon.com/console/home?region=us-east-1")
  assert.equal(M.consoleUrl({ kind: "static", region: "" }), "https://console.aws.amazon.com/console/home")
  assert.equal(M.consoleUrl(null), "")
})

test("copy options", () => {
  const prod = M.parseConfig(CONFIG).find((p) => p.name === "prod")
  assert.deepEqual([...M.copyOptions(prod, null)].map((o) => o.kind), ["export", "name", "account", "region"])
  assert.equal(M.copyOptions(prod, null)[0].value, "export AWS_PROFILE=prod")
  const withId = M.copyOptions(prod, { account: "111122223333", arn: "arn:aws:sts::111122223333:assumed-role/A/b" })
  assert.deepEqual([...withId].map((o) => o.kind), ["export", "name", "account", "arn", "region"])
  assert.equal(M.copyOptions({ name: "-x", kind: "static", account: "", roleArn: "", region: "" }, null).length, 0)
})

test("the bar's profile: setting, then AWS_PROFILE, then default, then first", () => {
  const profiles = M.parseConfig(CONFIG)
  assert.equal(M.pickProfile(profiles, "prod", "legacy").name, "prod")
  assert.equal(M.pickProfile(profiles, "gone", "legacy").name, "legacy")
  assert.equal(M.pickProfile(profiles, "", "").name, "default")
  assert.equal(M.pickProfile(profiles.slice(1), "", "").name, "prod")
  assert.equal(M.pickProfile([], "", ""), null)
})

test("search and the row cap", () => {
  const profiles = M.parseConfig(M.demo("large").config)
  assert.equal(profiles.length, 64)
  const all = M.filterProfiles(profiles, "", 40)
  assert.equal(all.shown.length, 40)
  assert.equal(all.hidden, 24)
  assert.deepEqual([...M.filterProfiles(profiles, "TEAM-07", 40).shown].map((p) => p.name), ["team-07"])
  assert.equal(M.filterProfiles(profiles, "sa-east", 40).shown[0].name, "prod-admin")
  assert.equal(M.filterProfiles(null, "x", 40).shown.length, 0)
})

test("demo data uses example accounts only", () => {
  const d = M.demo("connected")
  const profiles = M.parseConfig(d.config)
  assert.equal(profiles.length, 4)
  assert.equal(M.pickProfile(profiles, d.pinned, "").name, "prod-admin")
  assert.ok(d.identities["prod-admin"].ok)
  assert.equal(M.demo("expired").errors["prod-admin"], "expired")
  assert.equal(M.parseConfig(M.demo("empty").config).length, 0)
  for (const p of profiles) if (p.account) assert.match(p.account, /^(111122223333|444455556666|777788889999|123456789012)$/)
})

test("hostile lines parse in linear time and are skipped", () => {
  const started = Date.now()
  const wide = "[" + " ".repeat(5000)
  const longValue = "[profile x]\nregion = " + " ".repeat(262144) + "x"
  const nearMiss = "[" + " ".repeat(4000) + "x"
  for (const text of [wide, longValue, nearMiss, "[profile a]\nkey = " + "a ".repeat(2000) + "#"]) M.parseConfig(text)
  assert.ok(Date.now() - started < 500, "parsing took " + (Date.now() - started) + " ms")
  assert.equal(M.parseConfig(wide).length, 0)
  assert.equal(M.parseConfig(longValue)[0].region, "")
})

test("comments and spacing still parse", () => {
  const p = M.parseConfig("[ profile  spaced ]\nregion=us-east-1 # note\noutput = json;x\n[]\n[profile z]\nregion = eu-west-1 ; c")
  assert.deepEqual([...p.map((x) => x.name)], ["spaced", "z"])
  assert.equal(p[0].region, "us-east-1")
  assert.equal(p[0].output, "json;x")
  assert.equal(p[1].region, "eu-west-1")
})

test("unattended checks only for SSO and plain keys", () => {
  const p = M.parseConfig([
    "[default]", "region = us-east-1", "aws_access_key_id = AKIDEXAMPLE",
    "[sso-session s]", "sso_start_url = https://example.awsapps.com/start", "sso_region = us-east-1",
    "[profile sso]", "sso_session = s",
    "[profile mfa]", "mfa_serial = arn:aws:iam::123456789012:mfa/ada",
    "[profile proc]", "credential_process = /opt/bin/creds",
    "[profile role]", "role_arn = arn:aws:iam::123456789012:role/r", "source_profile = default",
    "[profile chained]", "source_profile = proc",
    "[profile loop-a]", "source_profile = loop-b",
    "[profile loop-b]", "source_profile = loop-a"
  ].join("\n"), "", true)
  const auto = Object.fromEntries(p.map((x) => [x.name, x.autoCheck]))
  assert.deepEqual(auto, { default: true, sso: true, mfa: false, proc: false, role: false, chained: false, "loop-a": false, "loop-b": false })
})

test("display text drops control, bidi and zero-width characters", () => {
  assert.equal(M.display("pro‮d​x\u0007⁦y"), "prodxy")
  const p = M.parseConfig("[profile ad‮min]\nsso_session = s​x\nsso_role_name = Ro\u0000le")
  assert.equal(p[0].name, "ad‮min")
  assert.equal(p[0].label, "admin")
  assert.equal(p[0].usable, false)
  assert.equal(p[0].session, "sx")
  assert.equal(p[0].role, "Role")
})

test("the config is read only when it is a regular file of at most 1 MiB", () => {
  assert.equal(M.configReadable("regular file 2048\n"), true)
  assert.equal(M.configReadable("regular empty file 0"), true)
  assert.equal(M.configReadable("regular file 1048577"), false)
  assert.equal(M.configReadable("fifo 0"), false)
  assert.equal(M.configReadable("character special file 0"), false)
  assert.equal(M.configReadable(""), false)
  assert.deepEqual([...M.statCommand("/home/ada/.aws/config")], ["stat", "-L", "-c", "%F %s", "--", "/home/ada/.aws/config"])
  assert.deepEqual([...M.statCommand("relative/config")], [])
})

test("the credentials filter is a fixed sed script with the path as an argument", () => {
  const cmd = [...M.credentialsReadCommand("/home/ada/.aws/credentials")]
  assert.deepEqual(cmd.slice(0, 6), ["env", "LC_ALL=C", "sed", "-n", "-E", "-e"])
  assert.deepEqual(cmd.slice(-2), ["--", "/home/ada/.aws/credentials"])
  assert.deepEqual([...M.credentialsReadCommand("relative/credentials")], [])
})

test("credentials make a plain config profile a role or a process, so it isn't auto-checked", () => {
  // What the sed filter prints: headers, key names, source_profile's value.
  const creds = "[default]\naws_access_key_id=\n[tool]\ncredential_process = /\n[assume]\nrole_arn = a\nsource_profile = default\nmfa_serial = a\n[profile chained]\nsource_profile = tool\n[<bad name>]\nrole_arn = a\n"
  const parsed = M.parseCredentials(creds).profiles
  assert.equal(parsed.tool.process, true)
  assert.equal(parsed.tool.provider, true)
  assert.equal(parsed.assume.role, true)
  assert.equal(parsed.assume.mfa, true)
  assert.equal(parsed.assume.source, "default")
  assert.equal(parsed.default.keys, true)
  assert.equal(parsed.default.ambiguous, false)
  assert.equal(parsed["<bad name>"], undefined)
  const config = "[default]\nregion = us-east-1\n[profile tool]\nregion = us-east-1\n[profile assume]\nregion = us-east-1\n[profile chained]\nregion = us-east-1\n[profile sso]\nsso_start_url = https://example.awsapps.com/start\nsso_region = us-east-1\n"
  const by = Object.fromEntries(M.parseConfig(config, creds, true).map((p) => [p.name, p]))
  assert.equal(by.default.kind, "static")
  assert.equal(by.default.autoCheck, true)
  assert.equal(by.tool.kind, "process")
  assert.equal(by.tool.autoCheck, false)
  assert.equal(by.assume.kind, "role")
  assert.equal(by.assume.autoCheck, false)
  assert.equal(by.chained.sourceProfile, "tool")
  assert.equal(by.chained.autoCheck, false)
  assert.equal(by.sso.autoCheck, true)
  // Without the credentials file no profile has proof of plain keys.
  const bare = Object.fromEntries(M.parseConfig(config, "", true).map((p) => [p.name, p]))
  assert.equal(bare.tool.kind, "static")
  assert.equal(bare.tool.autoCheck, false)
  assert.equal(bare.sso.autoCheck, true)
})

test("an indented role_arn is not understood, so the section is ambiguous", () => {
  const x = M.parseCredentials("[x]\n  role_arn = a\n").profiles.x
  assert.equal(x.role, false)
  assert.equal(x.ambiguous, true)
})

test("aws login (console) profiles: their own kind, checked unattended, logged in with aws login", () => {
  const p = M.parseConfig("[default]\nlogin_session = arn:aws:iam::123456789012:root\nregion = us-east-1")[0]
  assert.equal(p.kind, "login")
  assert.equal(M.canLogin(p), true)
  const cmd = [...M.loginCommand(p)]
  assert.equal(cmd[1], "--title=AWS login")
  assert.match(cmd[4], /^aws login --profile "\$1"/)
  assert.equal(cmd[cmd.length - 1], "default")
  assert.equal(M.canLogin({ name: "x", kind: "static" }), false)
  assert.deepEqual([...M.loginCommand({ name: "x", kind: "static" })], [])
  assert.equal(M.classifyError("Your login session has expired. Run aws login to reauthenticate."), "expired")
})
