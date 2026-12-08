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
