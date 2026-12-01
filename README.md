# Unmeasured

Family recipe archive that captures how elders actually cook — spoken, unmeasured, by smell and sound — and turns it into recipes the next generation can follow.

* Engineering spec: [`docs/SPEC.md`](docs/SPEC.md)
* Phase 0 — audio spike & golden set: [`docs/PHASE0.md`](docs/PHASE0.md)
* Phase 1 — app foundation, auth, roles, offline cache: [`docs/PHASE1.md`](docs/PHASE1.md)
* Phase 2 — Capture Studio and the durable write-up workflow: [`docs/PHASE2.md`](docs/PHASE2.md)
* Phase 3 — review, allergens, translation: [`docs/PHASE3.md`](docs/PHASE3.md)
* Phase 4 — Cook Mode, offline, sharing, export, account safety: [`docs/PHASE4.md`](docs/PHASE4.md)

```bash
npm install
npm run dev         # the PWA on http://localhost:5173 (demo mode until .env is filled in)
npm test            # unit, database (RLS/RPC), Worker and accessibility tests
npm run typecheck
npm run build
npm run worker:dev  # Worker (spike + /api) on http://127.0.0.1:8787 (needs workers/.dev.vars)
```
