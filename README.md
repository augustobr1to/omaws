# Omaws

[![CI](https://github.com/augustobr1to/omaws/actions/workflows/ci.yml/badge.svg)](https://github.com/augustobr1to/omaws/actions/workflows/ci.yml)

AWS CLI profiles in the [Omarchy](https://omarchy.org) bar.

<img src="preview.png" alt="The Omaws panel: four profiles with identity, account and region, and quick actions" width="420">

The picture uses the built-in demo data, not a real account.

- **Bar icon**: the AWS mark, in the urgent color when the profile the bar follows has an expired SSO session. Left click opens the panel, right click logs in again when the session expired (or checks the profile when it didn't), middle click checks it.
- **Header**: the bar's profile and the account it's signed in to, and two buttons: check every profile, and sign out of every SSO session (`aws sso logout`, after a second press).
- **Profiles**: one block each, read from `~/.aws/config` as it changes: how it gets credentials (SSO, console login from `aws login`, role, credential process or keys), who it is right now (`aws sts get-caller-identity`), the account and the region.
- **Quick actions** on each profile: **log in** in a terminal (`aws login` for console-login profiles, `aws sso login --profile …`), the **console** (the SSO portal for SSO profiles, otherwise the console home in the profile's region), a **terminal** with `AWS_PROFILE` and `AWS_REGION` set, **copy** (`export AWS_PROFILE=…`, the name, the account, the ARN or the region), **pin** to the bar, and **details** (role, SSO session, start URL, source profile).
- **Search**: with more than eight profiles, a search field filters by name, account, region, role or SSO session. At most 40 profiles are drawn at once.

## Keyboard

| Key | Action |
| --- | --- |
| `j` / `k`, arrows | move |
| `Enter` | check who the selected profile is |
| `l` | SSO login for the selected profile |
| `o` | open the console |
| `s` | open a terminal with the profile set |
| `c` | open the copy chooser, then a digit or Enter picks what to copy |
| `p` | make the bar follow the selected profile |
| `i` | show or hide details |
| `a` | check every profile |
| `r` | check the selected profile again |
| `/` | search profiles |
| `Esc` | close |

## Install

```bash
omarchy plugin add https://github.com/augustobr1to/omaws --enable
omarchy bar put augustobr1to.omaws --section right
```

Requires the AWS CLI v2 (`aws`), for example `sudo pacman -S aws-cli-v2`, and at least one profile (`aws configure sso` or `aws configure`). Copying needs `wl-copy`.

## Remove

```bash
omarchy plugin remove augustobr1to.omaws
```

This removes the widget only. Omaws never writes to `~/.aws` itself, so your profiles stay as they are.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `label` | `Off` | Optional text beside the bar icon: `Profile`, `Account`, `Region`, or `Title` (Omaws). |
| `profile` | empty | The profile the bar follows. Empty uses `AWS_PROFILE` from your session, then `default`, then the first profile. `p` in the panel sets it. |
| `checkIntervalMin` | `15` | How often the bar's profile is checked with AWS STS, so an expired session shows on the icon. `0` checks only when you open the panel. |

`aws sts get-caller-identity` is the only network call. It runs for the bar's profile every `checkIntervalMin` minutes and when you open the panel, and for other profiles only when you ask (Enter, `a`, or a click).

Checking a profile runs whatever produces its credentials. So the unattended checks (timer, start-up, opening the panel) only run for SSO and plain-key profiles. A profile that assumes a role, uses a `credential_process`, asks for an MFA code (`mfa_serial`), or is chained to one of those through `source_profile` is checked only when you ask: otherwise a credential program could prompt you every 15 minutes, and each role check would log an AssumeRole call.

## Commands

For scripts and Hyprland key bindings, through `omarchy-shell augustobr1to.omaws <command>`:

| Command | What it does |
| --- | --- |
| `toggle`, `open`, `close` | show or hide the panel |
| `status` | print the bar's profile and its account, or why the last check failed |
| `profiles` | print every profile name |
| `check [profile]`, `checkAll` | ask STS who a profile is (the bar's by default), or every profile |
| `login [profile]` | SSO login in a terminal |
| `logout` | sign out of every SSO session |
| `pin <profile>` | make the bar follow a profile |
| `openConsole [profile]`, `openShell [profile]` | open the console, or a terminal with the profile set |
| `copy <profile> <export\|name\|account\|arn\|region>` | copy something about a profile |
| `details <profile>` | show or hide a profile's details |
| `search <text>` | filter the profile list |
| `demo <connected\|expired\|large\|empty>` | show invented profiles instead of yours; `demo ""` goes back |

A key binding that logs the bar's profile in again, in `~/.config/hypr/bindings.lua` (pick a key that's free on your setup; `omarchy menu keybindings --print` lists the ones in use):

```lua
o.bind("SUPER + ALT + A", "AWS SSO login", "omarchy-shell augustobr1to.omaws login ''")
```

What's planned is in [TODO.md](TODO.md), and what changed is in [CHANGELOG.md](CHANGELOG.md).

## Safety

- Omaws reads `~/.aws/config` (or `$AWS_CONFIG_FILE`) whole. From `~/.aws/credentials` (or `$AWS_SHARED_CREDENTIALS_FILE`) it reads only what a fixed `sed` filter lets through: section headers, the name of every key without its value, `source_profile`'s value when it is a plain profile name, and a `?` for any other line. Access keys, secret keys, session tokens and the arguments of a `credential_process` never leave the file, so they never reach the shell's memory.
- Unattended checks (the timer, the first check at start, opening the panel) fail closed. A profile is checked with nobody asking only if it is an SSO or `aws login` profile, whose credentials come from the AWS CLI's own token cache, or a profile with an access key and nothing else, and only if all of this holds:
  - both files were read whole: not skipped, not cut short by the time limit, not failed, and not being re-read right now;
  - every line of the profile's section in both files was understood: no indented line, no line over 4096 characters, no line that isn't `key = value`, no key set twice, no section defined twice, and no key outside a fixed list of settings that never produce credentials (`region`, `output`, the `sso_*` settings, `login_session`, `cli_pager`, `retry_mode`, `endpoint_url` and the like, and the access key settings);
  - neither section sets `credential_process`, `role_arn`, `mfa_serial`, `credential_source` or `web_identity_token_file`;
  - the `sso-session` it names exists and is understood the same way, and every profile on its `source_profile` chain passes the same test.

  Everything else (a role, a `credential_process`, an MFA prompt, anything Omaws can't classify for certain) is checked only when you ask, and its details say so.
- It never opens the SSO token cache, never runs `aws configure export-credentials`, and never writes to `~/.aws` itself (the AWS CLI it runs maintains its own caches under `~/.aws/cli` and `~/.aws/sso`).
- Both files are read only after `stat` says each is a regular file of at most 1 MiB, then through `head -c` (config) or `sed` (credentials), with a 5 second limit, so a FIFO, a device or a huge file can't stall the shell. A change that lands mid-read queues one more read, and a read cut short keeps the last good result for display (but no unattended check runs on it). Lines longer than 4096 characters are not parsed, and every pattern runs in linear time.
- Profile names, roles and SSO session names are shown without control, bidirectional-override or zero-width characters, so one profile can't be made to look like another.
- Every command runs as an argv list, never through a shell. A profile name reaches `aws` only if it matches a strict pattern; one that doesn't is listed but its actions are disabled.
- The SSO login terminal runs a fixed script and gets the profile name as an argument, not pasted into the script.
- Regions, account numbers, ARNs and start URLs are checked against strict patterns before they're shown, copied, or opened; everything is drawn as plain text.

`tests/` covers this, including markup-shaped and option-shaped profile names.

## Develop

```bash
node --test tests/*.test.js
omarchy plugin validate .
omarchy agent look plugin . --set demoState=connected   # or expired, large, empty
```

To run your changes, push them and run `omarchy plugin update augustobr1to.omaws`.

## License

MIT. Omaws is not affiliated with Amazon Web Services or with Omarchy. AWS is a trademark of Amazon.com, Inc. or its affiliates.
