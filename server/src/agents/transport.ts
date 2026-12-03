import { request } from "node:http";
import { isIPv4 } from "node:net";
import { installedInterface } from "../apps/runtime-client.ts";
import { AGENT_RESULT_LIMIT } from "../apps/agent-kit.ts";

interface DispatchRequest {
  installation: { id: string; name: string; interfaceService: string; interfacePort: number | null };
  method: string;
  path: string;
  headers: Record<string, string>;
  /** A write's body, as JSON text. */
  body?: string;
}

/** Resolve the installed interface before taking the credential lock for delivery. */
export async function resolveAppTarget(call: DispatchRequest): Promise<string> {
  const { name, interfacePort } = call.installation;
  if (
    !/^[a-z][a-z0-9-]{0,29}$/.test(name) ||
    !Number.isInteger(interfacePort) ||
    !interfacePort ||
    interfacePort < 1 ||
    interfacePort > 65535
  )
    throw new Error("Invalid installation interface");
  if (!call.path.startsWith("/") || call.path.startsWith("//") || /[\\\r\n#]/.test(call.path))
    throw new Error("Invalid installation route");

  const { address } = await installedInterface(
    "ys-" + name,
    call.installation.id,
    call.installation.interfaceService,
    interfacePort,
  );
  if (!isIPv4(address)) throw new Error("Invalid installed interface");
  return `${address}:${interfacePort}`;
}

/**
 * The app's status and its JSON body. `usable` is false for a 2xx whose body is larger than the
 * result limit or isn't JSON.
 */
export function dispatchAppAction(
  call: DispatchRequest,
  target: string,
): Promise<{ status: number; body: unknown; usable: boolean }> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(15_000);
    // The status of the app's answer, once its headers have arrived.
    let answered: number | undefined;
    const req = request(
      {
        socketPath: "/run/ys-agent/edge.sock",
        method: call.method,
        path: call.path,
        signal,
        headers: {
          ...call.headers,
          // The length frames the body for every method, a DELETE included.
          ...(call.body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(call.body)) }),
          "x-ys-target": target,
        },
      },
      (res) => {
        const status = res.statusCode ?? 502;
        answered = status;
        // Never expose provider errors or redirect locations. Redirects are never followed.
        if (status < 200 || status >= 300) {
          res.destroy();
          resolve({ status, body: null, usable: false });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        // The app has answered, so a response that breaks off is an answer that can't be passed on,
        // not a call that never arrived.
        res.on("error", () => resolve({ status, body: null, usable: false }));
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > AGENT_RESULT_LIMIT) {
            res.destroy();
            resolve({ status, body: null, usable: false });
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            resolve({ status, body: size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null, usable: true });
          } catch {
            resolve({ status, body: null, usable: false });
          }
        });
      },
    );
    // The deadline can end the request after the app answered and before its body is read. That is
    // an answer that can't be passed on, as when the response itself breaks off.
    req.on("error", () =>
      answered === undefined ? reject(new Error("App transport unavailable")) : resolve({ status: answered, body: null, usable: false }),
    );
    req.end(call.body);
  });
}
