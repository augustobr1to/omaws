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

// The INI dialect of ~/.aws/config, and of the filtered view of
// ~/.aws/credentials (credentialsReadCommand), as sections of key = value:
//   [default]  [profile name]  [sso-session name]  [services name]
// Blank lines and # or ; comments are skipped. Anything else this parser does
// not fully understand marks its section `ambiguous` instead of being dropped:
// an indented line (the AWS CLI reads it as part of the key above, or as a
// nested setting like s3 =), a line over MAX_LINE, a header with odd spacing,
// a line that isn't key = value (the CLI also takes key: value), a key set
// twice, or a section defined twice. An ambiguous profile is never checked
// unattended (autoCheckable), because the CLI may see a setting here that
// this parser missed. A non-blank line before any section makes the whole
// file ambiguous (`stray`).
function parseIni(text) {
  var sections = []
  var current = null
  var stray = false
  var lines = str(text, 1048576).split(/\r?\n/)
  function unclear() { if (current) current.ambiguous = true; else stray = true }
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i]
    // No real setting is this long; not matching it keeps every pattern below
    // linear, so a malformed file can't stall the shell.
    if (line.length > MAX_LINE) { unclear(); continue }
    if (/^\s*([#;].*)?$/.test(line)) continue
    var head = /^\[([^\]]*)\]\s*$/.exec(line)
    if (head) {
      var title = head[1].trim().replace(/\s+/g, " ")
      current = { header: title, values: Object.create(null), keys: Object.create(null), ambiguous: title === "" || title !== head[1] }
      sections.push(current)
      continue
    }
    var kv = /^([A-Za-z0-9_.-]+)[ \t]*=(.*)$/.exec(line)
    if (!kv || !current) { unclear(); continue }
    var key = kv[1].toLowerCase()
    if (current.keys[key]) current.ambiguous = true
    current.keys[key] = true
    var value = str(kv[2])
    var comment = /\s[#;]/.exec(value)
    if (comment) value = value.slice(0, comment.index)
    current.values[key] = value.trim()
  }
  return { sections: sections, stray: stray }
}

// Keys that never make the AWS CLI run a program, assume a role or prompt.
// Any key not here or in PROVIDER_KEYS makes its section ambiguous.
var NEUTRAL_KEYS = [
  "region", "output", "sso_session", "sso_start_url", "sso_region", "sso_account_id", "sso_role_name",
  "sso_registration_scopes", "login_session", "cli_pager", "cli_timestamp_format", "retry_mode",
  "max_attempts", "endpoint_url", "ca_bundle", "parameter_validation", "duration_seconds", "external_id",
  "role_session_name", "aws_access_key_id", "aws_secret_access_key", "aws_session_token", "aws_account_id"
]
// Keys that decide how a profile gets credentials other than from keys or
// the CLI's own token cache. A profile (or its source_profile chain) with any
// of them is checked only when asked; source_profile is followed instead.
var PROVIDER_KEYS = ["credential_process", "role_arn", "mfa_serial", "credential_source", "web_identity_token_file", "source_profile"]

function knownKey(key) {
  return NEUTRAL_KEYS.indexOf(key) !== -1 || PROVIDER_KEYS.indexOf(key) !== -1
}

// What one section says about credentials: `ambiguous` if any line or key
// in it wasn't understood, `provider` if it names a way to get credentials
// that runs something, `keys` if it holds an access key.
function classifySection(section) {
  var out = { ambiguous: section.ambiguous, provider: false, keys: false, process: false, role: false, mfa: false }
  for (var key in section.keys) {
    if (!knownKey(key)) out.ambiguous = true
    else if (key !== "source_profile" && PROVIDER_KEYS.indexOf(key) !== -1) out.provider = true
  }
  out.keys = !!section.keys.aws_access_key_id
  out.process = !!section.keys.credential_process
  out.role = !!(section.keys.role_arn || section.keys.web_identity_token_file || section.keys.credential_source)
  out.mfa = !!section.keys.mfa_serial
  return out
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

// The credentials file holds secrets, so it is never read whole. This `sed`
// script, run in the C locale so `.` matches every byte, prints one line per
// line of the file that isn't blank or a comment:
//   [name]               a section header at the start of the line
//   source_profile=name  source_profile with a plain profile name as value
//   key=                 any other key, without its value
//   ?                    anything else: indented, over 4096 bytes, not key = value
// Access keys, secrets, session tokens and credential_process's arguments
// never leave the file. The script is fixed text and the path a separate
// argument.
var CREDENTIALS_SED = [
  "s/^.{4097}.*$/?/p", "t",
  "/^[[:space:]]*([#;].*)?$/d",
  "s/^(\\[[^]]{0,200}\\])[[:space:]]*$/\\1/p", "t",
  "s/^(source_profile)[ \\t]*=[ \\t]*([A-Za-z0-9_.@+-]{1,64})[[:space:]]*$/\\1=\\2/p", "t",
  "s/^([A-Za-z0-9_.-]{1,64})[ \\t]*=.*$/\\1=/p", "t",
  "s/^.*$/?/p"
].join("\n")

function credentialsReadCommand(path) {
  var p = str(path, 4096)
  return p.charAt(0) === "/" ? ["env", "LC_ALL=C", "sed", "-n", "-E", "-e", CREDENTIALS_SED, "--", p] : []
}

// What the filtered credentials say about each profile, as flags only.
// source_profile keeps a name, checked like any profile name. A section
// header with "profile " is taken as that profile too, and a profile named
// twice is ambiguous. `stray` is a line before any section, which leaves
// the whole file unclear.
function parseCredentials(text) {
  var out = Object.create(null)
  var parsed = parseIni(text)
  for (var i = 0; i < parsed.sections.length; i++) {
    var section = parsed.sections[i]
    var name = section.header.replace(/^profile /, "")
    if (safeProfile(name) === "") continue
    var flags = classifySection(section)
    flags.present = true
    flags.source = section.keys.source_profile ? safeProfile(section.values.source_profile) : ""
    if (section.keys.source_profile && flags.source === "") flags.ambiguous = true
    if (out[name]) flags.ambiguous = true
    out[name] = flags
  }
  return { profiles: out, stray: parsed.stray }
}

var NO_CREDENTIALS = { present: false, ambiguous: false, provider: false, keys: false, process: false, role: false, mfa: false, source: "" }

// `complete` must be true, meaning both files were read whole and nothing
// was cut short, skipped or failed; otherwise every profile is ambiguous.
function parseConfig(text, credentialsText, complete) {
  var credentials = parseCredentials(credentialsText)
  var parsed = parseIni(text)
  var sections = parsed.sections
  var fileUnclear = complete !== true || parsed.stray || credentials.stray
  var sessions = Object.create(null)
  var profiles = []
  for (var i = 0; i < sections.length; i++) {
    var h = sections[i].header
    var m = /^sso-session (.+)$/.exec(h)
    if (!m) continue
    var unclearSession = classifySection(sections[i]).ambiguous || sessions[m[1]] !== undefined
    sessions[m[1]] = { values: sections[i].values, ambiguous: unclearSession }
  }
  for (var j = 0; j < sections.length && profiles.length < MAX_PROFILES; j++) {
    var header = sections[j].header
    var name = header === "default" ? "default" : (/^profile (.+)$/.exec(header) || [])[1]
    if (!name) continue
    var v = sections[j].values
    var own = classifySection(sections[j])
    var c = Object.prototype.hasOwnProperty.call(credentials.profiles, name) ? credentials.profiles[name] : NO_CREDENTIALS
    var session = v.sso_session ? sessions[v.sso_session] : null
    // The credentials file can make a plain config profile a role or a
    // credential_process one; that decides whether it's checked unattended.
    var kind = profileKind(v)
    if (kind === "static" && c.role) kind = "role"
    else if (kind === "static" && c.process) kind = "process"
    var roleArn = safeArn(v.role_arn)
    var source = sections[j].keys.source_profile ? safeProfile(v.source_profile) : c.source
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
      startUrl: safeHttpsUrl(v.sso_start_url || (session ? session.values.sso_start_url : "")),
      ssoRegion: safeRegion(v.sso_region || (session ? session.values.sso_region : "")),
      sourceProfile: str(v.source_profile, 64) || c.source,
      mfa: str(v.mfa_serial) !== "" || c.mfa,
      // Not for display: what autoCheckable needs.
      ambiguous: fileUnclear || own.ambiguous || c.ambiguous || (v.sso_session !== undefined && (!session || session.ambiguous)) ||
        (sections[j].keys.source_profile === true && source === ""),
      provider: own.provider || c.provider,
      hasKeys: own.keys || c.keys,
      chainTo: source,
      autoCheck: false
    })
  }
  // A profile set twice keeps its last definition for display, and is
  // ambiguous: the CLI refuses a file like that, or may merge the two.
  var seen = Object.create(null)
  var unique = []
  for (var k = profiles.length - 1; k >= 0; k--) {
    if (seen[profiles[k].name]) { seen[profiles[k].name].ambiguous = true; continue }
    seen[profiles[k].name] = profiles[k]
    unique.unshift(profiles[k])
  }
  var byName = Object.create(null)
  for (var u = 0; u < unique.length; u++) byName[unique[u].name] = unique[u]
  for (var a = 0; a < unique.length; a++) unique[a].autoCheck = autoCheckable(unique[a], byName)
  return unique
}

// Whether a check may run with nobody asking: on the timer, at start, or when
// the panel opens. Checking a profile runs whatever produces its credentials,
// so this fails closed: it is true only on positive proof that the check
// needs nothing but the CLI's own token cache or plain keys.
//   - sso or login profiles, whose credentials come from the CLI's cache;
//   - static profiles with an access key in a section of their own, and
//     whose source_profile chain, if any, ends the same way.
// Every profile on the way must be fully understood (not `ambiguous`) and
// name no other credential source: a role makes an AssumeRole call (and may
// want an MFA code on a terminal nobody is watching), and a
// credential_process runs a program that may prompt. Everything else is
// checked only when asked.
function autoCheckable(profile, byName) {
  var p = profile
  for (var depth = 0; p && depth < 8; depth++) {
    if (p.ambiguous !== false || p.provider !== false || p.mfa || p.kind === "role" || p.kind === "process") return false
    if (p.kind === "sso" || p.kind === "login") return true
    if (p.kind !== "static" || p.hasKeys !== true) return false
    if (!p.chainTo) return true
    p = byName[p.chainTo]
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
    display: display, autoCheckable: autoCheckable, NEUTRAL_KEYS: NEUTRAL_KEYS, parseCredentials: parseCredentials, credentialsReadCommand: credentialsReadCommand, configReadable: configReadable, statCommand: statCommand,
    safeProfile: safeProfile, safeRegion: safeRegion, safeAccount: safeAccount, safeHttpsUrl: safeHttpsUrl,
    safeArn: safeArn, parseIni: parseIni, profileKind: profileKind, parseConfig: parseConfig,
    parseIdentity: parseIdentity, principal: principal, classifyError: classifyError,
    identityCommand: identityCommand, loginCommand: loginCommand, canLogin: canLogin, logoutCommand: logoutCommand,
    safeShell: safeShell, shellCommand: shellCommand, consoleUrl: consoleUrl, copyOptions: copyOptions,
    pickProfile: pickProfile, filterProfiles: filterProfiles, demo: demo
  }
}
