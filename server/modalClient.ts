export interface ModalConfig {
  healthUrl: string | null;
  dispatchUrl: string | null;
  validateUrl: string | null;
  statusUrl: string | null;
  secret: string;
}

export function getModalConfig(): ModalConfig {
  const base = process.env.MODAL_BASE_URL?.replace(/\/$/, "") || null;
  return {
    healthUrl: process.env.MODAL_HEALTH_URL || (base ? `${base}/health` : null),
    dispatchUrl: process.env.MODAL_DISPATCH_URL || (base ? `${base}/dispatch` : null),
    validateUrl: process.env.MODAL_VALIDATE_URL || (base ? `${base}/validate` : null),
    statusUrl: process.env.MODAL_STATUS_URL || (base ? `${base}/status` : null),
    secret: process.env.OPEN_PITCH_MODAL_SECRET || "",
  };
}

export function isModalConfigured(): boolean {
  const cfg = getModalConfig();
  return Boolean(cfg.dispatchUrl && cfg.secret && cfg.validateUrl);
}

export async function checkModalHealth(): Promise<{
  configured: boolean;
  reachable: boolean;
  status?: unknown;
  error?: string;
}> {
  const cfg = getModalConfig();
  if (!cfg.healthUrl) {
    return { configured: false, reachable: false, error: "MODAL_BASE_URL not configured" };
  }
  try {
    const res = await fetch(cfg.healthUrl, {
      headers: cfg.secret ? { "x-open-pitch-secret": cfg.secret } : {},
      signal: AbortSignal.timeout(18000),
    });
    if (!res.ok) {
      return { configured: true, reachable: false, error: `HTTP ${res.status}` };
    }
    const status = await res.json();
    return { configured: true, reachable: true, status };
  } catch (err) {
    return { configured: true, reachable: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function dispatchToModal(payload: Record<string, unknown>): Promise<{
  ok: boolean;
  modalCallId?: string;
  data?: unknown;
  error?: string;
}> {
  const cfg = getModalConfig();
  if (!cfg.dispatchUrl) {
    return { ok: false, error: "Modal worker endpoint (MODAL_DISPATCH_URL / MODAL_BASE_URL) is not configured." };
  }
  try {
    const res = await fetch(cfg.dispatchUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cfg.secret ? { "x-open-pitch-secret": cfg.secret } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000),
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      return { ok: false, error: data?.error || data?.detail || `Modal HTTP ${res.status}: ${text.slice(0, 300)}` };
    }
    return { ok: true, modalCallId: data?.modal_call_id || data?.call_id, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function validateCheckpointOnModal(payload: {
  policy_id: string;
  track: string;
  policy_format: string;
  download_url: string;
  sha256: string;
  control_arm?: string | null;
}): Promise<{ ok: boolean; report?: any; error?: string }> {
  const cfg = getModalConfig();
  if (!cfg.validateUrl) {
    return { ok: false, error: "Modal validator not configured" };
  }
  try {
    const res = await fetch(cfg.validateUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cfg.secret ? { "x-open-pitch-secret": cfg.secret } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(100000),
    });
    const data = await res.json();
    if (!res.ok) {
      return { ok: false, error: data?.error || data?.detail || `HTTP ${res.status}` };
    }
    return { ok: true, report: data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function pollModalCallStatus(callId: string): Promise<{ ok: boolean; status?: string; result?: any; error?: string }> {
  const cfg = getModalConfig();
  if (!cfg.statusUrl) return { ok: false, error: "Modal statusUrl not configured" };
  try {
    const url = `${cfg.statusUrl.replace(/\/$/, "")}/${encodeURIComponent(callId)}`;
    const res = await fetch(url, {
      headers: cfg.secret ? { "x-open-pitch-secret": cfg.secret } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: true, status: data.status, result: data.result, error: data.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
