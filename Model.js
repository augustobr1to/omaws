.pragma library

// Pure parsing and command building for Omaws. No QML types in here, so the
// tests in tests/ can run this file under plain Node.
//
// Omaws reads ~/.aws/config, reads ~/.aws/credentials only through a filter
// that keeps every secret in the file (credentialsReadCommand), and never asks
// the AWS CLI for credentials themselves. Profile names and values come from a file
// anyone with access to the account could have edited, and the identity comes
// from the network, so every string is bounded and anything that reaches a
// command line or a URL is checked against a strict pattern first.

var MAX_PROFILES = 200
var MAX_STRING = 256
var MAX_LINE = 4096
var MAX_CONFIG_BYTES = 1048576

function str(value, max) {
  var text = value === undefined || value === null ? "" : String(value)
  var limit = max || MAX_STRING
  return text.length > limit ? text.slice(0, limit) : text
}

// Text for display only: no control characters, and no bidi overrides or
// zero-width characters that could make one name pass for another.
function display(value, max) {
  return str(value, max).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
}

// A profile name we are willing to put after `--profile` and in AWS_PROFILE.
function safeProfile(value) {
  var name = str(value, 64)
  return /^[A-Za-z0-9][A-Za-z0-9_.@+-]{0,63}$/.test(name) ? name : ""
}

function safeRegion(value) {
  var region = str(value, 32).trim()
  return /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(region) ? region : ""
}

function safeAccount(value) {
  var account = str(value, 16).trim()
  return /^\d{12}$/.test(account) ? account : ""
}

// An https URL with a plain host and path, as an SSO start URL is written.
function safeHttpsUrl(value) {
  var url = str(value, 300).trim()
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~\/#-]*)?$/.test(url) ? url : ""
}

function safeArn(value) {
  var arn = str(value, 300).trim()
  return /^arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:\d{12}:[A-Za-z0-9+=,.@_\/:-]+$/.test(arn) ? arn : ""
}

// The INI dialect of ~/.aws/config:
//   [default]  [profile name]  [sso-session name]  [services name]
//   key = value, with # and ; comments, and indented lines that belong to a
//   nested key (s3 = \n  max_concurrent_requests = 20), which are skipped.
function parseIni(text) {
  var sections = []
  var current = null
  var lines = str(text, 1048576).split(/\r?\n/)
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    // No real setting is this long; skipping it keeps every pattern below
    // linear, so a malformed file can't stall the shell.
    if (line.length > MAX_LINE) continue
    if (/^\s*([#;].*)?$/.test(line)) continue
    var head = /^\s*\[([^\]]*)\]\s*$/.exec(line)
    if (head) {
      var title = head[1].trim().replace(/\s+/g, " ")
      if (title === "") continue
      current = { header: title, values: {} }
      sections.push(current)
      continue
    }
    if (!current || /^\s/.test(line)) continue
    var kv = /^([A-Za-z0-9_.-]+)\s*=(.*)$/.exec(line)
    if (!kv) continue
    var value = str(kv[2])
    var comment = /\s[#;]/.exec(value)
    if (comment) value = value.slice(0, comment.index)
    current.values[kv[1].toLowerCase()] = value.trim()
  }
  return sections
}

// How a profile gets its credentials, which decides what the panel offers.
//   sso      IAM Identity Center (sso_session or the legacy sso_start_url)
//   role     assumes a role from another profile or from web identity
//   process  an external credential_process
//   static   keys in ~/.aws/credentials or the environment (the keys
//            themselves are never read)
function profileKind(values) {
  if (values.sso_session || values.sso_start_url) return "sso"
  // `aws login` (AWS CLI 2.32+): the console's own sign-in, refreshed by the CLI.
  if (values.login_session) return "login"
  if (values.role_arn) return "role"
  if (values.credential_process) return "process"
  return "static"
}

function accountFromArn(arn) {
  var m = /^arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:(\d{12}):/.exec(str(arn))
  return m ? m[1] : ""
}

// The credentials file holds secrets, so it is never read whole. `grep -o`
// prints only section headers, the names of the keys that decide how a
// profile gets its credentials with the first character of their value (proof
// it is set), and source_profile's value (a profile name). Access keys,
// secrets, session tokens and credential_process's arguments never leave the
// file. Indented lines are sub-settings, not keys, so they don't match. The
// pattern is fixed text and the path a separate argument.
var CREDENTIAL_KEYS_PATTERN = "^[[:space:]]*\\[[^]]*\\][[:space:]]*$|^(credential_process|role_arn|mfa_serial)[[:space:]]*=[[:space:]]*[^[:space:]]|^source_profile[[:space:]]*=.*"

function credentialsReadCommand(path) {
  var p = str(path, 4096)
  return p.charAt(0) === "/" ? ["grep", "-E", "-o", "-m", "4000", "-e", CREDENTIAL_KEYS_PATTERN, "--", p] : []
}

// What the filtered credentials say about each profile, as flags only: the
// values of credential_process and role_arn are not kept, only that they're
// there. source_profile keeps a name, checked like any profile name.
function parseCredentials(text) {
  var out = {}
  var current = null
  var lines = str(text, 1048576).split(/\r?\n/)
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    if (line.length > MAX_LINE) continue
    var head = /^\s*\[([^\]]*)\]\s*$/.exec(line)
    if (head) {
      var name = head[1].trim().replace(/^profile\s+/, "")
      current = safeProfile(name) !== "" ? name : null
      if (current && !out[current]) out[current] = { process: false, role: false, mfa: false, source: "" }
      continue
    }
    if (!current) continue
    var kv = /^([a-z_]+)\s*=(.*)$/.exec(line)
    if (!kv) continue
    var key = kv[1]
    var flags = out[current]
    if (key === "credential_process") flags.process = kv[2].trim() !== ""
    else if (key === "role_arn") flags.role = kv[2].trim() !== ""
    else if (key === "mfa_serial") flags.mfa = kv[2].trim() !== ""
    else if (key === "source_profile") flags.source = safeProfile(kv[2].trim())
  }
  return out
}

function parseConfig(text, credentialsText) {
  var credentials = parseCredentials(credentialsText)
  var sections = parseIni(text)
  var sessions = {}
  var profiles = []
  for (var i = 0; i < sections.length; i++) {
    var h = sections[i].header
    var m = /^sso-session (.+)$/.exec(h)
    if (m) { sessions[m[1]] = sections[i].values; continue }
  }
  for (var j = 0; j < sections.length && profiles.length < MAX_PROFILES; j++) {
    var header = sections[j].header
    var name = header === "default" ? "default" : (/^profile (.+)$/.exec(header) || [])[1]
    if (!name) continue
    var v = sections[j].values
    var c = credentials[name] || { process: false, role: false, mfa: false, source: "" }
    var session = v.sso_session ? sessions[v.sso_session] || {} : {}
    // The credentials file can make a plain config profile a role or a
    // credential_process one; that decides whether it's checked unattended.
    var kind = profileKind(v)
    if (kind === "static" && c.role) kind = "role"
    else if (kind === "static" && c.process) kind = "process"
    var roleArn = safeArn(v.role_arn)
    profiles.push({
      name: str(name, 64),
      label: display(name, 64),
      usable: safeProfile(name) !== "",
      kind: kind,
      region: safeRegion(v.region),
      output: str(v.output, 16),
      account: safeAccount(v.sso_account_id) || accountFromArn(roleArn),
      role: display(v.sso_role_name, 64) || (roleArn ? roleArn.split("/").pop() : ""),
      roleArn: roleArn,
      session: display(v.sso_session, 64),
      startUrl: safeHttpsUrl(v.sso_start_url || session.sso_start_url),
      ssoRegion: safeRegion(v.sso_region || session.sso_region),
      sourceProfile: str(v.source_profile, 64) || c.source,
      mfa: str(v.mfa_serial) !== "" || c.mfa,
      autoCheck: false
    })
  }
  // A profile set twice keeps its last definition, as the CLI does.
  var seen = {}
  var unique = []
  for (var k = profiles.length - 1; k >= 0; k--) {
    if (seen[profiles[k].name]) continue
    seen[profiles[k].name] = true
    unique.unshift(profiles[k])
  }
  var byName = {}
  for (var u = 0; u < unique.length; u++) byName[unique[u].name] = unique[u]
  for (var a = 0; a < unique.length; a++) unique[a].autoCheck = autoCheckable(unique[a], byName)
  return unique
}

// Whether a check may run with nobody asking: on the timer, at start, or when
// the panel opens. Checking a profile runs whatever produces its credentials,
// so only SSO and plain-key profiles qualify. A role makes an AssumeRole call
// (and may want an MFA code on a terminal nobody is watching), and a
// credential_process runs a program that may prompt; anything chained to
// one of those through source_profile inherits the same. Those are checked
// only when asked.
function autoCheckable(profile, byName) {
  var p = profile
  for (var depth = 0; p && depth < 8; depth++) {
    if (p.mfa || p.kind === "role" || p.kind === "process") return false
    if (p.kind === "sso" || p.kind === "login") return true
    if (p.sourceProfile === "") return true
    p = byName[p.sourceProfile]
  }
  return false
}

// `stat -L -c '%F %s'`: read the config only if it is a regular file of at
// most 1 MiB, so a FIFO, a device or a giant file can't block the shell.
function configReadable(statLine) {
  var m = /^regular (?:empty )?file (\d+)$/.exec(str(statLine, 64).trim())
  return !!m && Number(m[1]) <= MAX_CONFIG_BYTES
}

function statCommand(path) {
  var p = str(path, 4096)
  return p.charAt(0) === "/" ? ["stat", "-L", "-c", "%F %s", "--", p] : []
}

// `aws sts get-caller-identity --output json`.
function parseIdentity(text) {
  var out = { ok: false, account: "", arn: "", principal: "" }
  var data
  try { data = JSON.parse(String(text || "")) } catch (e) { return out }
  if (!data || typeof data !== "object") return out
  out.arn = safeArn(data.Arn)
  out.account = safeAccount(data.Account) || accountFromArn(out.arn)
  out.ok = out.arn !== "" || out.account !== ""
  out.principal = principal(out.arn)
  return out
}

// The readable end of an ARN: "assumed-role/Admin/ada" or "user/ci".
function principal(arn) {
  var m = /^arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:\d{12}:(.+)$/.exec(str(arn))
  return m ? m[1] : ""
}

// Why an identity check failed, by what fixes it.
function classifyError(stderr) {
  var text = str(stderr, 4000)
  if (/token has expired|sso session .*expired|unauthorizedssotoken|error loading sso token|sso token .*(expired|invalid)|run aws sso login|refresh failed|login session .*(expired|invalid|not found)|run `?aws login|reauthenticate/i.test(text)) return "expired"
  if (/unable to locate credentials|no credentials|partial credentials/i.test(text)) return "nocreds"
  if (/could not connect to the endpoint|connection was closed|name or service not known|timed out|connect timeout/i.test(text)) return "network"
  if (/accessdenied|not authorized|expiredtoken|invalidclienttokenid|signaturedoesnotmatch/i.test(text)) return "denied"
  if (/profile .* could not be found/i.test(text)) return "missing"
  return "other"
}

function identityCommand(profile) {
  var p = safeProfile(profile && profile.name !== undefined ? profile.name : profile)
  return p === "" ? [] : ["aws", "sts", "get-caller-identity", "--profile", p, "--output", "json"]
}

var DONE = "; code=$?; omarchy-show-done $code"

// SSO login in a terminal, so its prompts and the browser hand-off are seen.
// The profile name goes in as "$1", never pasted into the script.
// Log in again in a terminal, so its prompts and the browser hand-off are
// seen: `aws sso login` for SSO profiles, `aws login` for console sessions.
function loginCommand(profile) {
  var kind = profile ? profile.kind : ""
  var p = kind === "sso" || kind === "login" ? safeProfile(profile.name) : ""
  if (p === "") return []
  return kind === "sso"
    ? ["omarchy-launch-tui", "--title=AWS SSO login", "bash", "-c", "aws sso login --profile \"$1\"" + DONE, "_", p]
    : ["omarchy-launch-tui", "--title=AWS login", "bash", "-c", "aws login --profile \"$1\"" + DONE, "_", p]
}

function canLogin(profile) {
  return !!profile && (profile.kind === "sso" || profile.kind === "login")
}

function logoutCommand() { return ["aws", "sso", "logout"] }

function safeShell(value) {
  var shell = str(value, 128)
  return /^\/[A-Za-z0-9._\/-]+$/.test(shell) && shell.indexOf("..") === -1 ? shell : "bash"
}

// A terminal with this profile (and its region) selected for every aws command.
function shellCommand(profile, userShell) {
  var p = profile ? safeProfile(profile.name) : ""
  if (p === "") return []
  var command = ["omarchy-launch-tui", "--title=aws " + p, "env", "AWS_PROFILE=" + p]
  var region = safeRegion(profile.region)
  if (region !== "") command.push("AWS_REGION=" + region)
  command.push(safeShell(userShell))
  return command
}

// Where the console is for a profile: the SSO portal for SSO profiles, which
// signs in to the right account, otherwise the console home in its region.
function consoleUrl(profile) {
  if (!profile) return ""
  var start = safeHttpsUrl(profile.startUrl)
  if (profile.kind === "sso" && start !== "") return start
  var region = safeRegion(profile.region)
  return "https://console.aws.amazon.com/console/home" + (region !== "" ? "?region=" + region : "")
}

// What can be copied about a profile, most wanted first.
function copyOptions(profile, identity) {
  var options = []
  if (!profile) return options
  var p = safeProfile(profile.name)
  if (p !== "") options.push({ kind: "export", value: "export AWS_PROFILE=" + p })
  if (p !== "") options.push({ kind: "name", value: p })
  var account = (identity && identity.account) || profile.account
  if (account) options.push({ kind: "account", value: account })
  var arn = (identity && identity.arn) || profile.roleArn
  if (arn) options.push({ kind: "arn", value: arn })
  if (profile.region) options.push({ kind: "region", value: profile.region })
  return options
}

// The profile the bar follows: the setting, then AWS_PROFILE from the
// session, then "default", then the first one.
function pickProfile(profiles, setting, envProfile) {
  var list = Array.isArray(profiles) ? profiles : []
  var wanted = [str(setting, 64), str(envProfile, 64), "default"]
  for (var w = 0; w < wanted.length; w++) {
    if (wanted[w] === "") continue
    for (var i = 0; i < list.length; i++) if (list[i].name === wanted[w]) return list[i]
  }
  return list.length > 0 ? list[0] : null
}

// Every word of the query must appear in the name, account, region or role.
function filterProfiles(profiles, query, limit) {
  var words = str(query, 64).toLowerCase().split(/\s+/).filter(function(w) { return w !== "" })
  var max = limit > 0 ? limit : 40
  var shown = [], hidden = 0
  var list = Array.isArray(profiles) ? profiles : []
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    var hay = (p.name + " " + p.account + " " + p.region + " " + p.role + " " + p.session).toLowerCase()
    var match = true
    for (var w = 0; w < words.length; w++) if (hay.indexOf(words[w]) === -1) { match = false; break }
    if (!match) continue
    if (shown.length < max) shown.push(p)
    else hidden++
  }
  return { shown: shown, hidden: hidden }
}

// Canned config and identities for looking at every state without an AWS
// account, or without showing a real one. Example account numbers only.
function demo(kind) {
  var config = [
    "[default]", "region = us-east-1", "output = json", "",
    "[sso-session acme]", "sso_start_url = https://example.awsapps.com/start", "sso_region = us-east-1", "",
    "[profile prod-admin]", "sso_session = acme", "sso_account_id = 111122223333", "sso_role_name = AdministratorAccess", "region = sa-east-1", "",
    "[profile staging]", "sso_session = acme", "sso_account_id = 444455556666", "sso_role_name = PowerUserAccess", "region = us-east-2", "",
    "[profile ci-deployer]", "role_arn = arn:aws:iam::777788889999:role/deployer", "source_profile = default", "region = eu-west-1"
  ].join("\n")
  if (kind === "large") {
    for (var i = 0; i < 60; i++) config += "\n\n[profile team-" + (i < 10 ? "0" : "") + i + "]\nsso_session = acme\nsso_account_id = 1000000000" + (i < 10 ? "0" : "") + i + "\nsso_role_name = ReadOnly\nregion = us-west-2"
  }
  var identities = {
    "prod-admin": { ok: true, account: "111122223333", arn: "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_AdministratorAccess_0123456789abcdef/ada", principal: "assumed-role/AWSReservedSSO_AdministratorAccess_0123456789abcdef/ada" },
    "default": { ok: true, account: "123456789012", arn: "arn:aws:iam::123456789012:user/ada", principal: "user/ada" }
  }
  var errors = { "ci-deployer": "denied" }
  if (kind === "expired") { delete identities["prod-admin"]; errors["prod-admin"] = "expired"; errors.staging = "expired" }
  if (kind === "empty") { config = ""; identities = {}; errors = {} }
  return { config: config, pinned: "prod-admin", identities: identities, errors: errors }
}

if (typeof module !== "undefined") {
  module.exports = {
    display: display, autoCheckable: autoCheckable, parseCredentials: parseCredentials, credentialsReadCommand: credentialsReadCommand, configReadable: configReadable, statCommand: statCommand,
    safeProfile: safeProfile, safeRegion: safeRegion, safeAccount: safeAccount, safeHttpsUrl: safeHttpsUrl,
    safeArn: safeArn, parseIni: parseIni, profileKind: profileKind, parseConfig: parseConfig,
    parseIdentity: parseIdentity, principal: principal, classifyError: classifyError,
    identityCommand: identityCommand, loginCommand: loginCommand, canLogin: canLogin, logoutCommand: logoutCommand,
    safeShell: safeShell, shellCommand: shellCommand, consoleUrl: consoleUrl, copyOptions: copyOptions,
    pickProfile: pickProfile, filterProfiles: filterProfiles, demo: demo
  }
}
