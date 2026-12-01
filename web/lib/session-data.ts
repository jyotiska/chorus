import type { Catalog } from "@/lib/api/chorus/client";
export type AgentProfile = Catalog["agents"][number];
export type SessionOption = { id: string; label: string; topic: string; context: string; deliverable: string; agents: AgentProfile[] };
const jarvisLabsAliases = new Map([
  ["deepseek/deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1017"],
  ["z-ai/glm-5.3-flash", "glm-5.3-flash"],
]);

export function catalogModel(catalog: Catalog, id: string) {
  const configured = catalog.models.find((model) => model.id === id);
  const currentId = jarvisLabsAliases.get(id);
  return configured ?? catalog.models.find((model) => model.id === currentId && model.provider === "jarvislabs");
}

export function sessionOptions(catalog: Catalog): SessionOption[] {
  return catalog.scenarios.filter((s) => s.collection === "chorus-web").map((s) => ({ id: s.id, label: s.title, topic: s.summary, context: s.problem, deliverable: s.deliverable,
    agents: s.suggestedAgents.flatMap((id) => catalog.agents.find((agent) => agent.id === id) ?? []) }));
}
