"use client";

import { useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { GeneratedPersona } from "@/lib/api/chorus/harness-client";
import { Portrait } from "@/lib/api/chorus/harness-workspace";
import { Kbd } from "./command-palette";
import { Sheet } from "./shell";

function AgentEditorSheet({
  agent,
  canRemove,
  existingNames,
  onSave,
  onRemove,
  onClose,
}: {
  agent: GeneratedPersona;
  canRemove: boolean;
  existingNames: string[];
  onSave: (updated: GeneratedPersona) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(agent.name);
  const [role, setRole] = useState(agent.role);
  const [domain, setDomain] = useState(agent.domain);
  const [introduction, setIntroduction] = useState(agent.introduction);
  const [personality, setPersonality] = useState(agent.personality);
  const [traitsText, setTraitsText] = useState(agent.traits.join(", "));
  const [strengths, setStrengths] = useState(agent.strengths);
  const [weaknesses, setWeaknesses] = useState(agent.weaknesses);
  const [systemPrompt, setSystemPrompt] = useState(agent.systemPrompt);
  const [todosText, setTodosText] = useState((agent.initialTodos ?? []).join("\n"));
  const [validationError, setValidationError] = useState("");

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedRole = role.trim();
    const trimmedDomain = domain.trim();
    const trimmedIntro = introduction.trim();
    const trimmedPersonality = personality.trim();
    const trimmedStrengths = strengths.trim();
    const trimmedWeaknesses = weaknesses.trim();
    const trimmedPrompt = systemPrompt.trim();

    if (!trimmedName || !trimmedRole || !trimmedDomain || !trimmedIntro || !trimmedPersonality || !trimmedStrengths || !trimmedWeaknesses || !trimmedPrompt) {
      setValidationError("Please fill in all required fields.");
      return;
    }
    const normalizedName = trimmedName.toLowerCase().replace(/\s+/g, " ");
    if (existingNames.includes(normalizedName)) {
      setValidationError("Each agent on the team needs a distinct name.");
      return;
    }

    const traits = traitsText
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 8);
    const initialTodos = todosText
      .split("\n")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 8);

    onSave({
      ...agent,
      name: trimmedName,
      role: trimmedRole,
      domain: trimmedDomain,
      introduction: trimmedIntro,
      personality: trimmedPersonality,
      traits,
      strengths: trimmedStrengths,
      weaknesses: trimmedWeaknesses,
      systemPrompt: trimmedPrompt,
      initialTodos,
    });
    onClose();
  }

  return (
    <Sheet title={`Edit ${agent.name}`} close={onClose}>
      <form className="agent-editor-form" onSubmit={handleSave}>
        <div className="agent-editor-identity">
          <span className="studio-agent-portrait agent-editor-avatar" aria-hidden="true">
            <Portrait agent={agent} />
          </span>
          <div className="agent-editor-identity-text">
            <strong>{name.trim() || agent.name}</strong>
            <span>{role.trim() || agent.role}</span>
          </div>
        </div>

        <div className="agent-editor-row">
          <label>
            <span>Name</span>
            <input
              type="text"
              maxLength={80}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setValidationError("");
              }}
            />
          </label>
          <label>
            <span>Role</span>
            <input
              type="text"
              maxLength={80}
              value={role}
              onChange={(event) => {
                setRole(event.target.value);
                setValidationError("");
              }}
            />
          </label>
        </div>

        <label>
          <span>Domain</span>
          <input
            type="text"
            maxLength={80}
            value={domain}
            onChange={(event) => {
              setDomain(event.target.value);
              setValidationError("");
            }}
          />
        </label>

        <label>
          <span>Introduction</span>
          <textarea
            rows={2}
            maxLength={500}
            value={introduction}
            onChange={(event) => {
              setIntroduction(event.target.value);
              setValidationError("");
            }}
          />
        </label>

        <label>
          <span>Personality</span>
          <textarea
            rows={2}
            maxLength={500}
            value={personality}
            onChange={(event) => {
              setPersonality(event.target.value);
              setValidationError("");
            }}
          />
        </label>

        <label>
          <span>Traits (comma-separated)</span>
          <input
            type="text"
            value={traitsText}
            placeholder="analytical, detail-oriented, pragmatic"
            onChange={(event) => setTraitsText(event.target.value)}
          />
        </label>

        <label>
          <span>Strengths</span>
          <textarea
            rows={2}
            maxLength={500}
            value={strengths}
            onChange={(event) => {
              setStrengths(event.target.value);
              setValidationError("");
            }}
          />
        </label>

        <label>
          <span>Weaknesses</span>
          <textarea
            rows={2}
            maxLength={500}
            value={weaknesses}
            onChange={(event) => {
              setWeaknesses(event.target.value);
              setValidationError("");
            }}
          />
        </label>

        <label>
          <span>Role guidance (system prompt)</span>
          <textarea
            rows={4}
            maxLength={2000}
            value={systemPrompt}
            onChange={(event) => {
              setSystemPrompt(event.target.value);
              setValidationError("");
            }}
          />
        </label>

        <label>
          <span>Starter todos (one per line)</span>
          <textarea
            rows={3}
            value={todosText}
            placeholder="One starter task per line"
            onChange={(event) => setTodosText(event.target.value)}
          />
        </label>

        {validationError && (
          <p role="alert" className="notice">
            {validationError}
          </p>
        )}

        <div className="agent-editor-actions">
          <button
            type="button"
            className="subtle-btn agent-remove-btn"
            disabled={!canRemove}
            title={canRemove ? "Remove agent from team" : "Keep at least one agent on the team"}
            onClick={() => {
              onRemove(agent.id);
              onClose();
            }}
          >
            <Trash2 aria-hidden="true" />
            Remove agent
          </button>
          <div className="agent-editor-save-group">
            <button type="button" className="subtle-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="studio-launch-btn">
              Save changes
            </button>
          </div>
        </div>
      </form>
    </Sheet>
  );
}

export function TeamReviewStep({
  prompt,
  modelLabel,
  reasoningLabel,
  budgetLabel,
  agents,
  busy,
  regenerating,
  error,
  mod,
  onBack,
  onRegenerate,
  onUpdateAgent,
  onRemoveAgent,
  onBuild,
}: {
  prompt: string;
  modelLabel: string;
  reasoningLabel?: string;
  budgetLabel?: string;
  agents: GeneratedPersona[];
  busy: boolean;
  regenerating: boolean;
  error: string;
  mod: string;
  onBack: () => void;
  onRegenerate: () => void;
  onUpdateAgent: (updated: GeneratedPersona) => void;
  onRemoveAgent: (id: string) => void;
  onBuild: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingAgent = agents.find((item) => item.id === editingId) ?? null;

  return (
    <section className="studio-home studio-team-review" aria-label="Review assembled agent team">
      <div className="studio-home-inner studio-review-inner">
        <div className="studio-review-topbar">
          <button
            type="button"
            className="subtle-btn"
            disabled={busy || regenerating}
            onClick={onBack}
          >
            <ArrowLeft aria-hidden="true" />
            Edit prompt
          </button>

          <button
            type="button"
            className="subtle-btn"
            disabled={busy || regenerating}
            onClick={onRegenerate}
          >
            <RefreshCw aria-hidden="true" className={regenerating ? "spin" : undefined} />
            {regenerating ? "Re-assembling…" : "Re-assemble team"}
          </button>
        </div>

        <header className="studio-review-header">
          <div className="studio-review-eyebrow">
            <Sparkles aria-hidden="true" />
            <span>
              {agents.length} {agents.length === 1 ? "agent" : "agents"} assembled by {modelLabel}
            </span>
          </div>
          <h1>Review your agent team</h1>
          <p className="studio-review-subtitle">
            Click any agent to inspect or edit their role, personality, guidance, and starter tasks before building.
          </p>
        </header>

        <div className="studio-review-prompt">
          <span className="studio-review-prompt-label">Brief</span>
          <p>{prompt}</p>
        </div>

        <ul className="studio-review-grid" role="list" aria-label="Assembled agents">
          {agents.map((agent) => (
            <li key={agent.id}>
              <button
                type="button"
                className="studio-review-card"
                disabled={busy || regenerating}
                aria-label={`Inspect and edit ${agent.name}, ${agent.role}`}
                onClick={() => setEditingId(agent.id)}
              >
                <div className="studio-review-card-head">
                  <span aria-hidden="true" className="studio-agent-portrait studio-review-avatar">
                    <Portrait agent={agent} />
                  </span>
                  <div className="studio-review-card-titles">
                    <strong>{agent.name}</strong>
                    <span>{agent.role}</span>
                  </div>
                  <span className="studio-review-edit-badge" aria-hidden="true">
                    <Pencil />
                    Edit
                  </span>
                </div>
                <p className="studio-review-intro">{agent.introduction}</p>
                {agent.traits.length > 0 && (
                  <div className="studio-review-traits" aria-hidden="true">
                    {agent.traits.slice(0, 3).map((trait) => (
                      <span key={trait} className="studio-review-trait">
                        {trait}
                      </span>
                    ))}
                  </div>
                )}
              </button>
            </li>
          ))}
        </ul>

        {error && (
          <div className="studio-notices">
            <p role="alert">{error}</p>
          </div>
        )}

        <div className="studio-review-footer">
          <div className="studio-review-meta">
            <span>{modelLabel}</span>
            {reasoningLabel && <span>· {reasoningLabel}</span>}
            {budgetLabel && <span>· {budgetLabel}</span>}
          </div>

          <button
            type="button"
            className="studio-launch-btn"
            disabled={busy || regenerating || agents.length === 0}
            onClick={onBuild}
          >
            <span>{busy ? "Building" : "Build"}</span>
            {!busy && <Kbd keys={[mod, "↵"]} />}
            {!busy && <ArrowUp aria-hidden="true" className="studio-launch-arrow" />}
          </button>
        </div>
      </div>

      {editingAgent && (
        <AgentEditorSheet
          key={editingAgent.id}
          agent={editingAgent}
          canRemove={agents.length > 1}
          existingNames={agents
            .filter((item) => item.id !== editingAgent.id)
            .map((item) => item.name.trim().toLowerCase().replace(/\s+/g, " "))}
          onSave={onUpdateAgent}
          onRemove={onRemoveAgent}
          onClose={() => setEditingId(null)}
        />
      )}
    </section>
  );
}
