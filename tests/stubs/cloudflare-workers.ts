/** Test stand-in for the `cloudflare:workers` runtime module. */
export class WorkflowEntrypoint<Env = unknown, P = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
  declare readonly _params?: P;
}
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
