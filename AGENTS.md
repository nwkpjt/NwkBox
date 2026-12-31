# NwkBox
Read docs/PROGRESS.md and relevant docs/SPEC.md before changes. See docs/PLAN.md and docs/DECISIONS.md.
Use Node 24, pnpm install --frozen-lockfile, pnpm lint, pnpm typecheck, pnpm test, pnpm build, pnpm e2e, pnpm package.
Main owns SQLite, secrets, files and networking. Renderer only accesses typed preload methods. Validate IPC. Never log secrets. Tests use loopback only. Keep changes scoped and update evidence. No release publishing.
