// DemoMed assessment runner (Node 18+). Fetch → score → print → optional submit.

// TS in this environment may not have @types/node.
declare const process: any;
declare const require: any;
declare const module: any;
declare const global: any;

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };
type FetchRes = { status: number; ok: boolean; json: () => Promise<any> };

const BASE = 'https://assessment.ksensetech.com/api';
const KEY = process.env.API_KEY || process.env.KSENSE_API_KEY || 'ak_6f2883e2e2acf0fdfe3ce10f7c754fcdf0ce173152c81759';

const LIMIT = 20;
const RETRIES = 5;
const BACKOFF_MS = 500;

type Patient = {
  patient_id?: string;
  age?: number | string;
  blood_pressure?: string;
  temperature?: number | string;
  [k: string]: any;
};

type Page = {
  data?: Patient[];
  patients?: Patient[];
  results?: Patient[];
  pagination?: { hasNext?: boolean };
  [k: string]: any;
};

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

async function getJson<T>(url: string, init: FetchInit, tries = RETRIES): Promise<T> {
  let a = 0;
  while (true) {
    try {
      const res: FetchRes = await (global as any).fetch(url, init);
      if (res.status === 429 || res.status === 500 || res.status === 503) throw new Error(`retryable ${res.status}`);
      if (!res.ok) throw new Error(`http ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      if (a >= tries) throw e;
      const wait = BACKOFF_MS * Math.pow(2, a) + Math.random() * 120;
      await sleep(wait);
      a++;
    }
  }
}

async function fetchAllPatients(): Promise<Patient[]> {
  const out: Patient[] = [];
  let page = 1;
  let next = true;

  while (next) {
    const url = `${BASE}/patients?page=${page}&limit=${LIMIT}`;
    const data = await getJson<Page>(url, { headers: { 'x-api-key': KEY, accept: 'application/json' } });

    const list = (Array.isArray(data.data) && data.data) || (Array.isArray(data.patients) && data.patients) || (Array.isArray(data.results) && data.results) || [];
    if (!list.length) break;

    out.push(...list);
    next = !!data.pagination?.hasNext;
    page++;
  }

  return out;
}

function toNum(x: any): number {
  const n = typeof x === 'number' ? x : Number(x);
  return Number.isFinite(n) ? n : NaN;
}

function parseBP(raw: any): [number, number] {
  if (typeof raw !== 'string') return [NaN, NaN];
  const parts = raw.split('/');
  if (parts.length !== 2) return [NaN, NaN];
  const s = parts[0] === '' ? NaN : Number(parts[0]);
  const d = parts[1] === '' ? NaN : Number(parts[1]);
  return [s, d];
}

function bpScore(s: number, d: number): number {
  if (Number.isNaN(s) || Number.isNaN(d)) return 0;
  if (s >= 140 || d >= 90) return 4;
  if ((s >= 130 && s <= 139) || (d >= 80 && d <= 89)) return 3;
  if (s >= 120 && s <= 129 && d < 80) return 2;
  if (s < 120 && d < 80) return 1;
  return 0;
}

function tempScore(t: any): number {
  const n = toNum(t);
  if (Number.isNaN(n)) return 0;
  if (n <= 99.5) return 0;
  if (n >= 99.6 && n <= 100.9) return 1;
  if (n >= 101) return 2;
  return 0;
}

function ageScore(a: any): number {
  const n = toNum(a);
  if (Number.isNaN(n)) return 0;
  if (n > 65) return 2;
  return 1; // <40 and 40-65 both map to 1
}

function hasBadData(p: Patient): boolean {
  const [s, d] = parseBP(p.blood_pressure);
  const t = toNum(p.temperature);
  const a = toNum(p.age);
  return Number.isNaN(s) || Number.isNaN(d) || Number.isNaN(t) || Number.isNaN(a);
}

function analyze(p: Patient) {
  const [s, d] = parseBP(p.blood_pressure);
  const t = toNum(p.temperature);
  const total = bpScore(s, d) + tempScore(p.temperature) + ageScore(p.age);
  return {
    total,
    fever: !Number.isNaN(t) && t >= 99.6,
    bad: hasBadData(p)
  };
}

function buildAlerts(patients: Patient[]) {
  const high = new Set<string>();
  const fever = new Set<string>();
  const bad = new Set<string>();

  for (const p of patients) {
    const id = p.patient_id;
    if (!id) continue;
    const r = analyze(p);
    if (r.total >= 4) high.add(id);
    if (r.fever) fever.add(id);
    if (r.bad) bad.add(id);
  }

  return {
    high_risk_patients: [...high],
    fever_patients: [...fever],
    data_quality_issues: [...bad]
  };
}

async function submit(payload: { high_risk_patients: string[]; fever_patients: string[]; data_quality_issues: string[] }) {
  const url = `${BASE}/submit-assessment`;
  // keep POST simple (no retries)
  return getJson<any>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': KEY },
      body: JSON.stringify(payload)
    },
    0
  );
}

async function main() {
  console.log('Fetching patients...');
  const patients = await fetchAllPatients();
  console.log(`Records: ${patients.length}`);

  const payload = buildAlerts(patients);
  console.log('high_risk_patients:', payload.high_risk_patients);
  console.log('fever_patients:', payload.fever_patients);
  console.log('data_quality_issues:', payload.data_quality_issues);

  if (String(process.env.SUBMIT_RESULTS).toLowerCase() === 'true') {
    console.log('Submitting...');
    const res = await submit(payload);
    console.log('Response:', res);
  }
}

if (require.main === module) {
  main().catch((e: any) => {
    console.error('Error:', e?.message || e);
    process.exit(1);
  });
}
