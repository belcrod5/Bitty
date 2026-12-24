import { createAlarmService, AlarmConflict, AlarmError } from "./alarm-service.mjs";
import { json } from "./http-json.mjs";
import { requireRunnerAuthentication } from "./runner-login-http.mjs";

export function createAlarmHttpHandler({ storePath, readJsonBody, broadcast }) {
  const request = createAlarmService({ storePath, broadcast });
  return async (req, res, pathname) => {
    if (pathname !== "/alarms" && pathname !== "/alarms/sync") return false;
    if (!requireRunnerAuthentication(req, res)) return true;
    const sync = pathname === "/alarms/sync";
    let body;
    if (req.method === "POST") {
      try { body = await readJsonBody(req, sync ? 128 * 1024 : 4096); }
      catch { json(res, 400, { error: "invalid_request" }); return true; }
    } else if (sync || req.method !== "GET") {
      json(res, 405, { error: "method_not_allowed" });
      return true;
    }
    try {
      const snapshot = await request(sync ? "sync" : req.method === "POST" ? "change" : "list", body);
      json(res, 200, snapshot);
    } catch (error) {
      if (error instanceof AlarmError) json(res, 400, { error: "invalid_alarm", message: error.message });
      else if (error instanceof AlarmConflict) json(res, 409, { error: "revision_conflict", message: error.message });
      else json(res, 503, { error: "alarm_store_unavailable" });
    }
    return true;
  };
}
