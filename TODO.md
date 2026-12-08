# To do

## Confirm on a real machine

- [ ] **Expired-session text**: the patterns in `classifyError` come from AWS CLI messages seen in the wild; AWS documents no exact wording. Check one with a real expired session.
- [ ] **SSO login terminal**: the browser hand-off and the follow-up check after login were tried with demo data only.

## Features

- [ ] **Session expiry time**: show when each SSO session ends, without reading the token cache (which holds the access token itself).
- [ ] **Console federation**: sign in to the console for a role or keys profile directly, through the federation endpoint, instead of opening the console home.
- [ ] **Regions**: change a profile's region from the panel (needs consent to write `~/.aws/config`).
- [ ] **Notifications**: optionally announce when the bar's SSO session expires.
- [ ] **More languages**: only English and Portuguese ship; Omarchy runs in 50.

## Project

- [ ] **QML tests**: `tests/` covers `Model.js`, the translations and the manifest. Add offscreen tests for the panel and the keyboard handling.
- [ ] **Shared service**: with several monitors, each bar runs its own checks; share one.
