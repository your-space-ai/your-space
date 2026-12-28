// rclone's remote control (journey 014). Each synced knowledge base has a container of stock
// `rclone rcd`, which the runtime manager runs and only the server reaches, on a Unix socket in that
// knowledge base's folder of the ys-sync volume. rclone answers an error with the request it was
// given, which can hold a remote's token, so only its error message is kept and never the request.
import { request } from "node:http";

/** Where the server mounts the ys-sync volume. Each knowledge base's socket is `<name>/rc.sock` in it. */
export const RC_SOCKETS = process.env.YS_SYNC_SOCKETS ?? "/run/ys-sync";
const CALL_TIMEOUT_MS = 30_000;

export class RcError extends Error {
  /** rclone's HTTP status, or 503 when its remote control can't be reached. */
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "RcError";
    this.status = status;
  }
}

/** A job rclone runs in the background (`_async`), as `job/status` describes it. */
export interface RcJob {
  group: string;
  finished: boolean;
  success: boolean;
  /** rclone's own words for what went wrong. Empty when the job worked. */
  error: string;
}

/** What the server needs of rclone's remote control. Tests give a fake. */
export interface Rc {
  call<T = Record<string, unknown>>(command: string, params?: Record<string, unknown>): Promise<T>;
}

/** A knowledge base's rclone, by the knowledge base's name. */
export type RcFor = (knowledgeBase: string) => Rc;

export function socketRcs(dir = RC_SOCKETS): RcFor {
  return (knowledgeBase) => ({
    call<T>(command: string, params: Record<string, unknown> = {}) {
      const body = Buffer.from(JSON.stringify(params));
      return new Promise<T>((resolve, reject) => {
        const req = request({ socketPath: `${dir}/${knowledgeBase}/rc.sock`, method: "POST", path: `/${command}`, headers: { "Content-Type": "application/json", "Content-Length": body.length } }, (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("error", reject);
          res.on("end", () => {
            let data: { error?: unknown };
            try {
              data = text ? (JSON.parse(text) as { error?: unknown }) : {};
            } catch {
              return reject(new RcError(`rclone answered ${command} with something that isn't JSON.`, 502));
            }
            if ((res.statusCode ?? 0) < 400) return resolve(data as T);
            // Only rclone's message is kept. The rest of the answer repeats the request.
            reject(new RcError(typeof data.error === "string" ? data.error.slice(0, 1000) : `rclone answered ${res.statusCode}.`, res.statusCode ?? 500));
          });
        });
        req.on("error", (error) => reject(error instanceof RcError ? error : new RcError("The sync for this knowledge base isn't running.", 503)));
        req.setTimeout(CALL_TIMEOUT_MS, () => req.destroy(new RcError("The sync for this knowledge base stopped answering.", 504)));
        req.end(body);
      });
    },
  });
}
