/**
 * Every backend husk has (06 §3.1): a static list, no plugin loading. Importing this module
 * registers them; entry points (the CLI, the commands, the test setup) do, core never does.
 */
import { registerBackends } from "../core/project/registry.ts";
import { typescript } from "./typescript/index.ts";

export const backends = [typescript];
registerBackends(backends);
