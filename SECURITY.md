# Security

Report a vulnerability through [GitHub's private reporting](https://github.com/pipilot-dev/pipilot-desk/security/advisories/new), not in a public issue.

Your PiPilot session is kept in the operating system's keychain, or in `~/.pipilot/credentials.json` readable only by you. It is shared with the PiPilot CLI, and it is sent only to PiPilot's own servers. The agent does not run in folders you have not marked as trusted.
