---
name: desklattice-windows-control
description: Local-first authorized Windows 11 UI Automation, capture, verified click/type/scroll, and target revalidation.
---
# DeskLattice Windows Control Skill

1. Always verify an explicit user-authorized `WindowTarget` binding (`hwnd`, `pid`, `exePath`) before observing or acting.
2. Prefer local UI Automation (`window_observe`) before taking screenshots. Never attempt to read redacted password fields (`[REDACTED_SECRET]`).
3. Revalidate target window focus and control rect before every action; never blindly retry on drift or focus loss.
4. Any consequential click (submit, send, delete, pay, publish) requires explicit human approval bound to the canonical SHA-256 `argsDigest`.
5. Respect Global Stop (`Ctrl+Alt+Backspace`) immediately.
