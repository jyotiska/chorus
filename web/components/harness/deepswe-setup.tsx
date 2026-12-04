"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CampaignManifest, DeepSWECatalog, DeepSWECondition } from "@/lib/api/chorus/harness-client";
import { HarnessSelect } from "./select";
import { harness, message } from "./shell";

type Slot = DeepSWECondition["slots"][number];
const neutral = (): Slot => ({ guidance: "neutral", profileId: null, model: null });
const guidanceOptions = [
  { value: "neutral", label: "No personality or role" },
  { value: "role", label: "Role only" },
  { value: "full", label: "Full profile" },
];
const effortOptions = [
  { value: "", label: "Harness default" },
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
];
const workerEffortOptions = [
  { value: "", label: "Use team effort" },
  ...effortOptions.slice(1),
];

function SetupSelect(props: ComponentProps<typeof HarnessSelect>) {
  const id = useId();
  return (
    <div className="setting-field">
      <label htmlFor={id}>{props.label}</label>
      <HarnessSelect {...props} id={id} />
    </div>
  );
}

function ConditionEditor({ value, catalog, actions, change }: {
  value: DeepSWECondition;
  catalog: DeepSWECatalog;
  actions: ReactNode;
  change: (condition: DeepSWECondition) => void;
}) {
  const profiles = catalog.agents.filter(agent => agent.role);
  const models = catalog.models.filter(model => !model.hiddenFromPicker).map(model => ({
    value: model.id, label: model.label, disabled: model.available === false,
  }));
  const workerModels = [{ value: "", label: "Use team model" }, ...models];
  const profileOptions = profiles.map(profile => ({ value: profile.id, label: profile.name }));
  function editSlot(index: number, patch: Partial<Slot>) {
    change({ ...value, slots: value.slots.map((slot, i) => i === index ? { ...slot, ...patch } : slot) });
  }
  function removeSlot(index: number) {
    const removed = index + 1;
    const slots = value.slots.filter((_, i) => i !== index).map(slot => {
      if (!slot.review || slot.review.recipientSlot < removed) return slot;
      return { ...slot, review: slot.review.recipientSlot === removed ? undefined :
        { ...slot.review, recipientSlot: slot.review.recipientSlot - 1 } };
    });
    change({ ...value, slots });
  }
  return (
    <section className="swe-panel swe-condition" aria-label={value.name || "Condition"}>
      <header className="swe-panel-header swe-condition-header">
        <label className="swe-condition-name">
          Condition name
          <input required maxLength={80} value={value.name} onChange={e => change({ ...value, name: e.target.value })} />
        </label>
        <div className="swe-buttons">{actions}</div>
      </header>
      <div className="swe-setup-fields">
        <SetupSelect label="Team model" value={value.model} options={models} onValueChange={model => change({ ...value, model })} />
        <SetupSelect label="Reasoning effort" value={value.reasoningEffort ?? ""} options={effortOptions}
          onValueChange={effort => change({ ...value, reasoningEffort: (effort || undefined) as DeepSWECondition["reasoningEffort"] })} />
        <label>Total model calls<input type="number" min={1} max={10000} placeholder="No limit" value={value.callLimit ?? ""}
          onChange={e => change({ ...value, callLimit: e.target.value === "" ? null : Number(e.target.value) })} /></label>
        <label>Solving time (seconds)<input type="number" min={1} max={86400} required value={value.solvingSeconds || ""}
          onChange={e => change({ ...value, solvingSeconds: Number(e.target.value) })} /></label>
      </div>
      {catalog.publicCheckProfile && (
        <label className="swe-checkbox">
          <input type="checkbox" checked={!!value.publicChecks} onChange={e => change({ ...value,
            publicChecks: e.target.checked ? catalog.publicCheckProfile?.digest : undefined })} />
          <span>Allow agents to run public checks <small>{catalog.publicCheckProfile.profile.name}</small></span>
        </label>
      )}
      <div className="swe-workers">
        <header className="swe-panel-header">
          <h3>Workers <span className="swe-count">{value.slots.length}</span></h3>
          <button type="button" className="subtle-btn" disabled={value.slots.length >= 15}
            onClick={() => change({ ...value, slots: [...value.slots, neutral()] })}>
            <Plus aria-hidden="true" /> Add worker
          </button>
        </header>
        <ol className="swe-roster" role="list">
          {value.slots.map((slot, i) => {
            const recipients = value.slots.flatMap((candidate, j) => j !== i && !candidate.review ? [j + 1] : []);
            const isRecipient = value.slots.some(candidate => candidate.review?.recipientSlot === i + 1);
            const review = slot.review;
            const profile = profiles.find(agent => agent.id === slot.profileId);
            const model = slot.model
              ? catalog.models.find(option => option.id === slot.model)?.label ?? slot.model
              : "Team model";
            return (
              <li key={i}>
                <details className="swe-worker">
                  <summary>
                    <strong>Worker {i + 1}</strong>
                    <span className="swe-worker-profile">
                      {profile?.name ?? "No profile"}
                      {slot.guidance === "role" && <small>Role only</small>}
                    </span>
                    <span className="swe-worker-model">{model}</span>
                    <ChevronDown aria-hidden="true" />
                  </summary>
                  <div className="swe-worker-editor">
                    <div className="swe-setup-fields">
                      <SetupSelect label="Guidance" value={slot.guidance} options={guidanceOptions} onValueChange={next => {
                        const guidance = next as Slot["guidance"];
                        editSlot(i, { guidance, profileId: guidance === "neutral" ? null : slot.profileId ?? profiles[0].id });
                      }} />
                      {slot.guidance !== "neutral" && (
                        <SetupSelect label="Profile" value={slot.profileId} options={profileOptions}
                          onValueChange={profileId => editSlot(i, { profileId })} />
                      )}
                      <SetupSelect label="Worker model" value={slot.model ?? ""} options={workerModels}
                        onValueChange={model => editSlot(i, { model: model || null })} />
                      <SetupSelect label="Worker effort" value={slot.reasoningEffort ?? ""} options={workerEffortOptions}
                        onValueChange={effort => editSlot(i, { reasoningEffort: (effort || undefined) as Slot["reasoningEffort"] })} />
                    </div>
                    <label className="swe-checkbox">
                      <input type="checkbox" checked={!!review} disabled={!review && (isRecipient || !recipients.length)}
                        onChange={e => editSlot(i, { review: e.target.checked ? { recipientSlot: recipients[0], path: "", question: "" } : undefined })} />
                      Review a pinned file
                    </label>
                    {review && (
                      <div className="swe-setup-fields">
                        <SetupSelect label="Send review to" value={String(review.recipientSlot)}
                          options={recipients.map(recipient => ({ value: String(recipient), label: `Worker ${recipient}` }))}
                          onValueChange={recipient => editSlot(i, { review: { ...review, recipientSlot: Number(recipient) } })} />
                        <label>File to review<input required maxLength={240} value={review.path}
                          onChange={e => editSlot(i, { review: { ...review, path: e.target.value } })} /></label>
                        <label>Review question<input required maxLength={500} value={review.question}
                          onChange={e => editSlot(i, { review: { ...review, question: e.target.value } })} /></label>
                      </div>
                    )}
                    <button type="button" className="subtle-btn" aria-label={`Remove worker ${i + 1}`} disabled={value.slots.length === 1}
                      onClick={() => removeSlot(i)}>Remove worker</button>
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

export function DeepSWESetup() {
  const router = useRouter();
  const [catalog, setCatalog] = useState<DeepSWECatalog | null>(null);
  const [taskId, setTaskId] = useState("");
  const [conditions, setConditions] = useState<DeepSWECondition[]>([]);
  const [repeats, setRepeats] = useState(1);
  const [name, setName] = useState("DeepSWE comparison");
  const [history, setHistory] = useState<Awaited<ReturnType<typeof harness.campaigns>>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef({ key: "", id: "" });
  useEffect(() => {
    const controller = new AbortController();
    void harness.deepsweCatalog(controller.signal).then(c => {
      if (controller.signal.aborted) return;
      setCatalog(c);
      setTaskId(c.task?.id ?? c.tasks?.[0]?.task.id ?? "");
      setConditions([{ name: "Default team", model: c.model.id, callLimit: c.callLimit, solvingSeconds: c.solvingSeconds,
        slots: c.problem.participantIds.map(profileId => ({ profileId, guidance: "full", model: null })) }]);
    }).catch(e => { if (!controller.signal.aborted) setError(message(e)); });
    void harness.campaigns().then(list => { if (!controller.signal.aborted) setHistory(list); })
      .catch(e => { if (!controller.signal.aborted) setError(message(e)); });
    return () => controller.abort();
  }, []);
  if (!catalog || !conditions.length) return error ? <p role="alert">{error}</p> : <p role="status">Checking DeepSWE availability…</p>;
  const tasks = catalog.tasks ?? [];
  const selected = tasks.find(entry => entry.task.id === taskId);
  const taskCatalog = selected ? { ...catalog, ...selected, publicCheckProfile: selected.publicCheckProfile } : catalog;
  const trials = conditions.length * repeats;
  const hasCallLimit = conditions.every(c => c.callLimit !== null);
  const calls = repeats * conditions.reduce((sum, c) => sum + (c.callLimit ?? 0), 0);
  const unavailable = conditions.some(c => [c.model, ...c.slots.map(s => s.model ?? c.model)].some(id =>
    !catalog.models.some(m => m.id === id && m.available !== false)));
  const reason = catalog.unavailableReason || (unavailable ? "Choose an available model for each worker." : "");
  async function launch() {
    if (!taskCatalog.task || reason || busy) return;
    setBusy(true);
    setError("");
    try {
      const settings = { name: trials === 1 ? conditions[0].name : name, task: taskCatalog.task, conditions, seed: 0, repeats };
      const key = JSON.stringify(settings);
      if (pending.current.key !== key) pending.current = { key, id: crypto.randomUUID() };
      const manifest: CampaignManifest = { ...settings, requestId: pending.current.id };
      const report = await harness.launchCampaign(manifest);
      router.push(`/deepswe/${encodeURIComponent(report.id)}`);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  function selectTask(id: string) {
    const entry = tasks.find(option => option.task.id === id);
    if (!entry) return;
    setTaskId(entry.task.id);
    setConditions(current => current.map(condition => condition.publicChecks === entry.publicCheckProfile?.digest
      ? condition
      : { ...condition, publicChecks: undefined }));
  }

  function applyPreset() {
    const base = conditions[0];
    setConditions([
      { ...base, name: "Solo", slots: [neutral()] },
      { ...base, name: "Team of three", slots: [neutral(), neutral(), neutral()] },
    ]);
    setRepeats(3);
  }

  function duplicateCondition(condition: DeepSWECondition) {
    let number = conditions.length + 1;
    while (conditions.some(item => item.name === `Condition ${number}`)) number++;
    setConditions([...conditions, { ...condition, name: `Condition ${number}` }]);
  }

  return (
    <form
      className="swe-form"
      onSubmit={event => { event.preventDefault(); void launch(); }}
      onInvalidCapture={event => {
        if (!(event.target instanceof Element)) return;
        const worker = event.target.closest<HTMLDetailsElement>(".swe-worker");
        if (worker) worker.open = true;
      }}
    >
      <section className="swe-panel" aria-labelledby="swe-task-title">
        <header className="swe-panel-header">
          <h2 id="swe-task-title">Repository task</h2>
          <code className="swe-task-id">{taskCatalog.problem.id}</code>
        </header>
        {tasks.length > 1 ? (
          <HarnessSelect label="DeepSWE task" value={taskId} disabled={busy} onValueChange={selectTask}
            options={tasks.map(entry => ({ value: entry.task.id, label: entry.problem.title }))} />
        ) : <h3 className="swe-task-title">{taskCatalog.problem.title}</h3>}
        {taskCatalog.problem.statement && (
          <details className="swe-statement">
            <summary><ChevronDown aria-hidden="true" /> Problem statement</summary>
            <p className="saved-statement">{taskCatalog.problem.statement}</p>
          </details>
        )}
      </section>

      <section className="swe-conditions" aria-labelledby="swe-conditions-title">
        <header className="swe-panel-header">
          <h2 id="swe-conditions-title">Conditions</h2>
          <button type="button" className="subtle-btn" onClick={applyPreset}>Use solo vs. team preset</button>
        </header>
        {conditions.map((condition, index) => (
          <ConditionEditor
            key={index}
            value={condition}
            catalog={taskCatalog}
            change={next => setConditions(conditions.map((old, i) => i === index ? next : old))}
            actions={<>
              <button type="button" className="subtle-btn" disabled={conditions.length >= 8}
                onClick={() => duplicateCondition(condition)}>Duplicate condition</button>
              {conditions.length > 1 && (
                <button type="button" className="subtle-btn"
                  onClick={() => setConditions(conditions.filter((_, i) => i !== index))}>Remove condition</button>
              )}
            </>}
          />
        ))}
      </section>

      <section className="swe-panel" aria-labelledby="swe-launch-title">
        <h2 id="swe-launch-title">Launch</h2>
        <div className="swe-setup-fields">
          <label>Repeats per condition<input type="number" required min={1} max={30} value={repeats || ""}
            onChange={event => setRepeats(Number(event.target.value))} /></label>
          {trials > 1 && (
            <label>Campaign name<input value={name} maxLength={100} required onChange={event => setName(event.target.value)} /></label>
          )}
        </div>
        {reason && <p role="status" className="notice">{reason}</p>}
        {error && <p role="alert">{error}</p>}
        <footer className="swe-panel-header swe-launch-footer">
          <p>{trials} {trials === 1 ? "trial" : "trials"} · {hasCallLimit ? `Up to ${calls} model calls` : "No model-call ceiling"}</p>
          <button type="submit" className="primary-btn" disabled={!taskCatalog.task || !!reason || busy}>
            {busy ? "Starting…" : trials === 1 ? "Start DeepSWE run" : "Start campaign"}
            <ArrowUpRight aria-hidden="true" />
          </button>
        </footer>
      </section>

      {history.length > 0 && (
        <details className="swe-panel swe-campaigns">
          <summary>
            <ChevronDown aria-hidden="true" /> <span>Saved campaigns</span> <span className="swe-count">{history.length}</span>
          </summary>
          <ul role="list">
            {history.map(item => (
              <li key={item.id}>
                <Link href={`/deepswe/${encodeURIComponent(item.id)}`}>
                  <span>{item.name}</span>
                  <span className="swe-campaign-meta">
                    {item.status} <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </form>
  );
}
