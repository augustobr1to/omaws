# Changelog

## 1.0.0

First release.

- Bar icon: the AWS mark, in the urgent color when the bar's profile has an expired SSO session. Left click opens the panel, right click logs in again (or checks the profile), middle click checks it.
- Panel: every profile in `~/.aws/config`, with how it gets credentials, who it is (`aws sts get-caller-identity`), the account and the region.
- Quick actions: SSO login in a terminal, the console, a terminal with the profile set, copy, pin to the bar, and details.
- Check every profile at once, and sign out of every SSO session.
- Search with more than eight profiles; at most 40 drawn at once.
- Commands for scripts and key bindings, and a `demo` command for screenshots.
- English and Portuguese.
