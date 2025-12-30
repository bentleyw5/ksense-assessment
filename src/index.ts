declare const process: any;

const BASE = "https://assessment.ksensetech.com/api";
const API_KEY =
  process?.env?.API_KEY ||
  process?.env?.KSENSE_API_KEY ||
  "ak_6f2883e2e2acf0fdfe3ce10f7c754fcdf0ce173152c81759";

const LIMIT = 20;
const MAX_RETRIES = 6;
const BASE_DELAY = 350;

type AnyObj = Record<string, any>;
type Patient = AnyObj & { patient_id?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function jitter(ms: number) {
  const j = Math.floor(Math.random() * 200);
  return ms + j;
}

function isRetryableStatus(s: number) {
  return s === 429 || s === 500 || s === 503;
}

async function getJson(url: string, init?: AnyObj) {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        const status = res.status;
        if (isRetryableStatus(status) && attempt < MAX_RETRIES) {
          attempt++;
          await sleep(jitter(BASE_DELAY * Math.pow(2, attempt)));
          continue;
        }
        const txt = await safeText(res);
        throw new Error(`HTTP ${status}: ${txt || "request failed"}`);
      }
      return await res.json();
    } catch (e: any) {
      if (attempt < MAX_RETRIES) {
        attempt++;
        await sleep(jitter(BASE_DELAY * Math.pow(2, attempt)));
        continue;
      }
      throw e;
    }
  }
}

async function safeText(res: any) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function pickArray(payload: any): any[] {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.patients)) return payload.patients;
  if (Array.isArray(payload.results)) return payload.results;
  return [];
}

async function fetchPage(page: number): Promise<Patient[]> {
  const url = `${BASE}/patients?page=${page}&limit=${LIMIT}`;
  const data = await getJson(url, {
    method: "GET",
    headers: { "x-api-key": API_KEY }
  });
  return pickArray(data) as Patient[];
}

async function fetchAllPatients(): Promise<Patient[]> {
  const all: Patient[] = [];
  const seen = new Set<string>();

  let page = 1;
  while (true) {
    const rows = await fetchPage(page);

    if (!rows || rows.length === 0) break;

    for (const p of rows) {
      const id = String(p?.patient_id || "").trim();
      if (!id) continue;
      if (!seen.has(id)) {
        seen.add(id);
        all.push(p);
      }
    }

    await sleep(120);
    page++;
  }

  return all;
}

// ---------- scoring ----------

function parseNum(v: any): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (s === "" || s === "null" || s === "undefined") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseBP(v: any): { sys: number; dia: number } | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s || !s.includes("/")) return null;
  const parts = s.split("/");
  if (parts.length !== 2) return null;

  const [a, b] = parts;
  const aT = a.trim();
  const bT = b.trim();

  if (!aT || !bT) return null;

  const sys = parseNum(aT);
  const dia = parseNum(bT);

  if (sys === null || dia === null) return null;
  return { sys, dia };
}

function bpScore(bp: any): { score: number; bad: boolean } {
  const p = parseBP(bp);
  if (!p) return { score: 0, bad: true };

  const { sys, dia } = p;

  // Stage 2: Highest priority (Systolic ≥140 OR Diastolic ≥90)
  if (sys >= 140 || dia >= 90) {
    return { score: 4, bad: false };
  }

  // Stage 1: (Systolic 130-139 OR Diastolic 80-89)
  const stage1Sys = sys >= 130 && sys <= 139;
  const stage1Dia = dia >= 80 && dia <= 89;
  if (stage1Sys || stage1Dia) {
    return { score: 3, bad: false };
  }

  // Elevated: (Systolic 120-129 AND Diastolic <80)
  if (sys >= 120 && sys <= 129 && dia < 80) {
    return { score: 2, bad: false };
  }

  // Normal: (Systolic <120 AND Diastolic <80)
  if (sys < 120 && dia < 80) {
    return { score: 1, bad: false };
  }

  return { score: 0, bad: true };
}

function tempScore(t: any): { score: number; fever: boolean; bad: boolean } {
  const n = parseNum(t);
  if (n === null) return { score: 0, fever: false, bad: true };

  if (n <= 99.5) return { score: 0, fever: false, bad: false };
  if (n >= 99.6 && n <= 100.9) return { score: 1, fever: true, bad: false };
  if (n >= 101.0) return { score: 2, fever: true, bad: false };

  return { score: 0, fever: false, bad: false };
}

function ageScore(a: any): { score: number; bad: boolean } {
  const n = parseNum(a);
  if (n === null) return { score: 0, bad: true };

  if (n > 65) return { score: 2, bad: false };
  if (n >= 40 && n <= 65) return { score: 1, bad: false };
  if (n < 40) return { score: 1, bad: false };

  return { score: 0, bad: true };
}

function uniq(ids: string[]) {
  return Array.from(new Set(ids)).sort();
}

function buildAlerts(patients: Patient[]) {
  const high: string[] = [];
  const fever: string[] = [];
  const dq: string[] = [];

  for (const p of patients) {
    const id = String(p?.patient_id || "").trim();
    if (!id) continue;

    const bp = bpScore(p?.blood_pressure);
    const tp = tempScore(p?.temperature);
    const ag = ageScore(p?.age);

    const total = bp.score + tp.score + ag.score;
    const hasDataQualityIssue = bp.bad || tp.bad || ag.bad;

    // High risk: total score >= 5 AND no data quality issues
    if (total >= 5 && !hasDataQualityIssue) {
      high.push(id);
    }

    // Fever: temperature ≥ 99.6°F
    if (tp.fever) {
      fever.push(id);
    }

    // Data quality issues: any invalid/missing data
    if (hasDataQualityIssue) {
      dq.push(id);
    }
  }

  return {
    high_risk_patients: uniq(high),
    fever_patients: uniq(fever),
    data_quality_issues: uniq(dq)
  };
}

// ---------- submit ----------

async function submit(results: AnyObj) {
  const url = `${BASE}/submit-assessment`;
  const res = await getJson(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY
    },
    body: JSON.stringify(results)
  });
  return res;
}

// ---------- main ----------

async function main() {
  const debugMode = String(process?.env?.DEBUG || "").toLowerCase() === "true";

  console.log("Fetching patients...");
  const patients = await fetchAllPatients();
  console.log("Records:", patients.length);

  if (debugMode) {
    console.log("\n=== DEBUG: ALL PATIENTS ===");
    for (const p of patients) {
      const id = String(p?.patient_id || "").trim();
      if (!id) continue;
      const bp = bpScore(p?.blood_pressure);
      const tp = tempScore(p?.temperature);
      const ag = ageScore(p?.age);
      const total = bp.score + tp.score + ag.score;
      console.log(`${id}: BP=${p?.blood_pressure} (${bp.score}), T=${p?.temperature} (${tp.score}), Age=${p?.age} (${ag.score}) = ${total} | Fever=${tp.fever} | Bad: BP=${bp.bad} T=${tp.bad} Age=${ag.bad}`);
    }
  }

  const alerts = buildAlerts(patients);

  console.log("\n=== RESULTS ===");
  console.log("high_risk_patients:", alerts.high_risk_patients.length, alerts.high_risk_patients);
  console.log("fever_patients:", alerts.fever_patients.length, alerts.fever_patients);
  console.log("data_quality_issues:", alerts.data_quality_issues.length, alerts.data_quality_issues);

  const doSubmit = String(process?.env?.SUBMIT_RESULTS || "").toLowerCase() === "true";
  if (doSubmit) {
    console.log("\nSubmitting...");
    const resp = await submit(alerts);
    console.log("Response:", JSON.stringify(resp, null, 2));
  } else {
    console.log("\n💡 To submit: $env:SUBMIT_RESULTS=\"true\"; node dist/index.js");
    console.log("💡 To debug: $env:DEBUG=\"true\"; node dist/index.js");
  }
}

main().catch((e: any) => {
  console.error("Error:", e?.message || e);
  process.exit?.(1);
});