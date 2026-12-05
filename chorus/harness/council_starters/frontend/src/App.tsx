import { useEffect, useState } from "react";
import { Activity, CheckCircle2, AlertCircle } from "lucide-react";

type HealthState = "checking" | "ok" | "error";

export function App() {
  const [health, setHealth] = useState<HealthState>("checking");

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: { status?: string }) => {
        if (active) setHealth(data.status === "ok" ? "ok" : "error");
      })
      .catch(() => {
        if (active) setHealth("error");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-12">
      <section className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-3 text-slate-900">
          <Activity className="h-6 w-6 text-indigo-600" aria-hidden="true" />
          <h1 className="text-2xl font-semibold tracking-tight">Chorus Web App Starter</h1>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          Vite + React 19 + Tailwind CSS + Lucide frontend connected to an Express 5 + Node 24{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">node:sqlite</code> backend.
        </p>
        <div
          role="status"
          className="mt-6 inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3.5 py-1.5 text-sm font-medium text-slate-700"
        >
          {health === "ok" ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              <span>Backend API connected</span>
            </>
          ) : health === "error" ? (
            <>
              <AlertCircle className="h-4 w-4 text-rose-600" aria-hidden="true" />
              <span>Backend API unavailable</span>
            </>
          ) : (
            <span>Checking backend health…</span>
          )}
        </div>
      </section>
    </main>
  );
}
