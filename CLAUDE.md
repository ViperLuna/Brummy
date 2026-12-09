# Brummy — session notes for Claude

- Read `ROADMAP.md` first: settled rules, what's done, what's next. Update it when rules or plans change.
- The owner ("Viper") has approved pushing to `main` (auto-deploys to GitHub Pages) and the dev branch `ccr-d4c7fdfb-x2g0eg`. No PRs unless asked.
- Before pushing: `npx tsc --noEmit && npx vitest run && npx vite build`.
- Engine (`src/engine`) stays pure/JSON-serializable. Hand sorting/arranging is local UI state only, never in `GameState`.
- Browser checks: Playwright against `npx vite preview --port 4173 --host 127.0.0.1`; `window.brummy` exposes state helpers for tests.
- Don't change settled rules without asking.
- If the owner's exact same message arrives twice, it's an app glitch (their words). Treat it as one message, not as emphasis or a correction.
