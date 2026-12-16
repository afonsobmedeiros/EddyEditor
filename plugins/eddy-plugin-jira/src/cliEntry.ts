import { runJiraCli } from './server/jiraCli.js';
import { setServerBridgeContext, type ServerBridgeContext } from './server/runtimeBridge.js';

export async function run(ctx: ServerBridgeContext & { args: string[] }): Promise<number> {
  setServerBridgeContext(ctx);
  return runJiraCli(ctx.args || []);
}
