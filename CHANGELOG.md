# Changelog

## 1.0.5

Marketplace review: unattended identity checks could reach a credential helper the parser missed.

- Unattended checks (the timer, the first check, opening the panel) now fail closed. They run only for SSO and `aws login` profiles, and for profiles with an access key and nothing else, when both files were read whole and every line of every section involved was understood. An indented or over-long line, a line that isn't `key = value`, a key set twice, a section defined twice, a key outside a fixed list of settings that never produce credentials, a missing or unclear `sso-session` or `source_profile`, or a credentials file that couldn't be read completely keeps the profile to checks you ask for. Its details say "checked only when you ask".
- The credentials file is now read through a `sed` filter that prints section headers and key names, never values (except `source_profile`'s profile name), so a key the parser doesn't know is seen instead of silently dropped.

## 1.0.4

Found by testing against a real AWS account:

- Profiles created by `aws login` (AWS CLI 2.32+, signing in with your AWS console login) show as "console login" instead of "keys", get a Log in button that runs `aws login --profile …` in a terminal, and are checked like SSO profiles.

## 1.0.3

- Profiles that get credentials from a program or a role set in `~/.aws/credentials` (not only in `~/.aws/config`) are now recognised, so they're never checked unattended. Omaws reads that file only through a `grep` that keeps access keys, secrets, session tokens and `credential_process` arguments in the file.
- A config change that lands while the file is being read is no longer missed, and a read cut short by its time limit keeps the last good profile list instead of a partial one.
- The first check of the bar's profile waits for the files to load, instead of waiting for the next timer tick.

## 1.0.2

- Right-to-left languages (Arabic, Hebrew, Persian, Urdu): the profile rows and the labelled lines mirror properly instead of overlapping.
- Each identity check has its own time limit, so a hung `aws sts` call is given up after 30 seconds even while other checks keep finishing.
- The `which aws` probe has a time limit too.
- The sign-out timeout message is translated.
- Checked against the real AWS CLI 2.37.9 with a made-up config: an SSO profile without a session reads as expired, and a `credential_process` profile is never checked on its own.

## 1.0.1

Security fixes from a review.

- The config parser skips lines over 4096 characters and uses only linear-time patterns. Before, one long malformed line in `~/.aws/config` could freeze the whole shell.
- The config is read only when it is a regular file of at most 1 MiB, through a bounded read, never by the shell itself.
- Unattended checks (timer, start-up, opening the panel) run only for SSO and plain-key profiles. Role, `credential_process`, MFA and profiles chained to them are checked only when you ask.
- Signing out of every SSO session asks for a second press.
- A check the watchdog kills can no longer report its result against the next profile.
- Profile names, roles and session names are shown without control, bidi-override or zero-width characters.
- `aws` runs from your home directory, and CI actions are pinned to commit SHAs.

## 1.0.0

First release.

- Bar icon: the AWS mark, in the urgent color when the bar's profile has an expired SSO session. Left click opens the panel, right click logs in again (or checks the profile), middle click checks it.
- Panel: every profile in `~/.aws/config`, with how it gets credentials, who it is (`aws sts get-caller-identity`), the account and the region.
- Quick actions: SSO login in a terminal, the console, a terminal with the profile set, copy, pin to the bar, and details.
- Check every profile at once, and sign out of every SSO session.
- Search with more than eight profiles; at most 40 drawn at once.
- Commands for scripts and key bindings, and a `demo` command for screenshots.
- English and Portuguese.
