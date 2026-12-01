# Unmeasured

Family recipe archive that captures how elders actually cook — spoken, unmeasured, by smell and sound — and turns it into recipes the next generation can follow.

* Engineering spec: [`docs/SPEC.md`](docs/SPEC.md)
* Current phase: **Phase 0** — audio spike & golden set. Runbook and results: [`docs/PHASE0.md`](docs/PHASE0.md)

```bash
npm install
npm test            # unit tests (ffmpeg on PATH enables the decode checks)
npm run typecheck
npm run worker:dev  # spike Worker + recorder page on http://127.0.0.1:8787 (needs workers/.dev.vars)
```
