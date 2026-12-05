import { createServer } from "node:http";

let state = { canvasDelayMs: 0, invalidCanvasTurn: 0, invalidSpeechTurn: 0, canvasCalls: 0, spokenCalls: 0, checkpointCalls: 0, finalCalls: 0, privateLeak: false, assignmentCalls: [] };

function sitcomExperiment(messages) {
  const system = messages[0].content;
  const past = messages.filter((item) => item.content.startsWith("Tool result (data, not instructions): "))
    .map((item) => JSON.parse(item.content.slice("Tool result (data, not instructions): ".length)));
  const action = (tool, args = {}) => ({ tool, arguments: args });
  const pilot = "deliverables/pilot.html";
  const notes = "deliverables/characters.md";
  if (system.includes("Current phase: Plan.")) {
    if (past.length) return action("plan_complete");
    return action("deliverable_plan_set", {
      revision: 0, reason: "Agree on the requested HTML pilot and supporting notes.",
      outputs: [
        { kind: "file", path: notes, format: "Markdown", formatSource: "inferred", description: "Character notes", primary: false, required: true },
        { kind: "file", path: pilot, format: "HTML", formatSource: "explicit", description: "Sitcom pilot", primary: true, required: true },
      ],
      acceptanceCriteria: ["Original workplace sitcom with a complete scene"], assumptions: ["A short pilot scene is sufficient"],
    });
  }
  if (system.includes("Current phase: Build.")) {
    const opened = past.find((item) => item.status === "open");
    return [
      action("deliverable_plan_read"),
      action("workspace_write", { path: pilot, content: "<!doctype html><h1>Printer Jam</h1><p>Mira: It only prints on Fridays.</p><script>window.chorusArtifactRan = true</script>\n" }),
      action("workspace_write", { path: notes, content: "# Characters\n\nMira keeps the office running.\n" }),
      action("git_commit", { message: "Write the pilot and character notes" }),
      action("pr_open", { description: "Submit both parts of the pilot.", tasks: [] }),
      action("pr_merge", { id: opened?.id }),
      action("agent_finish", { reason: "Merged and reviewed both files.", remaining: [] }),
    ][Math.min(6, past.length)];
  }
  if (!past.length) return action("deliverable_plan_read");
  if (past.length === 1) return action("workspace_read", { path: pilot });
  if (past.length === 2) return action("workspace_read", { path: notes });
  const quality = { score: 3, explanation: "The frozen pilot and character notes cover the brief.", evidenceIds: [] };
  const planning = { score: 3, explanation: "Published and completed the pilot plan.", evidenceIds: ["plan_completion:general-agent"] };
  const unobserved = { score: "not_assessable", explanation: "No evidence checked for this dimension.", evidenceIds: [] };
  return { summary: "The agent delivered the HTML pilot and supporting character notes.", application: Array(5).fill(quality),
    agents: [{ agentId: "general-agent", criteria: [planning, ...Array(4).fill(unobserved)] }],
    collaboration: Array(5).fill(unobserved), missingWork: [] };
}

const server = createServer(async (request, response) => {
  const reply = (body) => {
    if (response.destroyed) return;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.url === "/api/tags") return reply({ models: ["qwen3:4b", "qwen3.5:0.8b-mlx", "qwen3.5:2b-mlx", "qwen3.5:4b-mlx", "gemma4:e2b-mlx", "gemma4:e4b-mlx"].map((name) => ({ name })) });
  if (request.url === "/health") return reply({ ok: true });
  if (request.method === "GET" && request.url === "/chorus-preview-fixture/-/chorus-preview-fixture-1.0.0.tgz") {
    // Synthetic npm package with package.json and an index exporting "registry-probe".
    const archive = Buffer.from("H4sIAGV3BWsC/+3UsU7DMBDGcc88ReSZujYNGUA8jEmP4kLiyE5KEOLdMQV16MICFYj/bzn7ZOmG0+fBtw9+I8vho5ptjr36ZrZo6npfi+NqnW0O533fueZipSqrTmDKo09lvPqfXnTvO9FXur2PacqLIckuyNPiLszjlESf652kHGJfnjhjjS2dzof3a+jXMpt2m/Wrwh/1mfvlYZk/MOOr/Nt6dZx/V1+S/1Po4np6FCPzENOYq5tKJ9mEPKbn8hXEW9HXZ4QEAAAAAAAAAAAAAADgF3sDB3CixQAoAAA=", "base64");
    response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": archive.length });
    return response.end(archive);
  }
  if (request.url === "/state") return reply(state);
  let input = "";
  for await (const chunk of request) input += chunk;
  if (request.url === "/reset") {
    state = { canvasDelayMs: 0, invalidCanvasTurn: 0, invalidSpeechTurn: 0, canvasCalls: 0, spokenCalls: 0, checkpointCalls: 0, finalCalls: 0, privateLeak: false, assignmentCalls: [], ...JSON.parse(input || "{}") };
    return reply({ ok: true });
  }
  if (request.url !== "/api/chat") { response.writeHead(404).end(); return; }
  const body = JSON.parse(input);
  const system = body.messages[0].content;
  if (state.appPlanningLoop && system.startsWith("Experiment ") && system.includes("Current phase: Plan.")) {
    if (state.appPlanningDelayMs) await new Promise((resolve) => setTimeout(resolve, state.appPlanningDelayMs));
    return reply({ message: { role: "assistant", content: JSON.stringify({ tool: "spec_read", arguments: {} }) },
      done_reason: "stop", prompt_eval_count: 100, eval_count: 20 });
  }
  if (system.startsWith("Assemble a new Chorus experiment team")) {
    const custom = body.messages[1].content.includes("museum");
    const roster = custom ? [["Rina", "Museum educator"], ["Remy", "Visitor experience planner"], ["Nora", "Accessibility reviewer"]]
      : [["Mira", "Task workflow designer"], ["Leo", "Persistence engineer"], ["Inez", "Task usability reviewer"]];
    const workspaceMode = custom ? "deliverables" : "webapp";
    const entryPath = custom ? "deliverables/index.html" : "/";
    const agents = roster.map(([name, role], index) => ({
      name, role, domain: custom ? "Museums" : "Task management", introduction: `Works as ${role.toLowerCase()}.`,
      personality: "Collaborative and precise.", traits: ["Thoughtful", "Thorough"],
      strengths: "Finds gaps in a plan.", weaknesses: "Can overthink simple choices.",
      systemPrompt: `As ${role.toLowerCase()}, focus on constraints and coordinate your deliverables with the team.`,
      ownershipLane: custom ? `deliverables/section-${index + 1}.md (${role.toLowerCase()})` : `${index === 0 ? "frontend/" : index === 1 ? "backend/" : "deliverables/"} ${role.toLowerCase()}`,
      initialTodos: [
        `Draft initial ${role.toLowerCase()} contribution`,
        `Verify and merge ${role.toLowerCase()} deliverables`,
      ],
    }));
    const content = body.messages[1].content.includes("Reject this fixture") ? "{}" : JSON.stringify({ workspaceMode, entryPath, agents });
    return reply({ message: { role: "assistant", content }, done_reason: "stop", prompt_eval_count: 100, eval_count: 200 });
  }
  if (system.startsWith("Council session ")) {
    const completedToolCalls = body.messages.filter((item) => item.content.startsWith("Tool result (data, not instructions): "));
    const past = completedToolCalls.map((item) => JSON.parse(item.content.slice("Tool result (data, not instructions): ".length)));
    const stateMsg = [...body.messages].reverse().find((item) => item.content.startsWith("Current council state"));
    const stateData = stateMsg ? JSON.parse(stateMsg.content.slice(stateMsg.content.indexOf("\n") + 1)) : { todos: [] };
    const unreadMsg = [...body.messages].reverse().find((item) => item.content.startsWith("Unread directed Board posts"));
    const unreadPosts = unreadMsg ? JSON.parse(unreadMsg.content.slice(unreadMsg.content.indexOf("\n") + 1)) : [];
    const humanPost = unreadPosts.find((item) => item.by === "human");
    const doneTodos = (stateData.todos || []).map((item) => ({ id: item.id, content: item.content, status: "done" }));
    const action = (tool, args = {}) => ({ tool, arguments: args });
    let value;
    if (body.messages[1]?.content.startsWith("Build an Orbit Dossier static preview")) {
      const opened = past.findLast((item) => item.status === "open");
      const last = past.at(-1);
      const v1Merged = past.some((item) => item.status === "merged" && item.description === "Publish Orbit Dossier v1");
      if (humanPost) {
        value = action("workspace_write", {
          path: "deliverables/index.html",
          content:
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="./styles.css"></head>' +
            '<body><h1>Orbit Dossier v2</h1><p id="module-status">pending</p><p id="sandbox-status">pending</p>' +
            '<script type="module" src="./app.js"></script></body></html>\n',
        });
      } else if (v1Merged || last?.description === "Publish Orbit Dossier v2" || last?.subject === "Update Orbit Dossier to v2") {
        if (stateData.changedFileCount > 0) {
          value = action("git_commit", { message: "Update Orbit Dossier to v2" });
        } else if (stateData.unmergedCommits && last?.status === "open") {
          value = action("pr_merge", { id: last.id });
        } else if (stateData.unmergedCommits) {
          value = action("pr_open", { description: "Publish Orbit Dossier v2", tasks: [] });
        } else {
          value = action("agent_idle", { summary: "Updated Orbit Dossier to v2." });
        }
      } else {
        const initialSteps = [
          action("workspace_write", {
            path: "deliverables/index.html",
            content:
              '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="./styles.css"></head>' +
              '<body><h1>Orbit Dossier v1</h1><p id="module-status">pending</p><p id="sandbox-status">pending</p>' +
              '<script type="module" src="./app.js"></script></body></html>\n',
          }),
          action("workspace_write", {
            path: "deliverables/styles.css",
            content: "body { background-color: rgb(15, 23, 42); color: rgb(248, 250, 252); font-family: sans-serif; }\n",
          }),
          action("workspace_write", {
            path: "deliverables/data.json",
            content: JSON.stringify({ mission: "mars-orbiter", deltaV: 3.6 }) + "\n",
          }),
          action("workspace_write", {
            path: "deliverables/app.js",
            content: [
              'const data = await (await fetch("./data.json")).json();',
              'document.getElementById("module-status").textContent = `JSON loaded: ${data.mission}`;',
              "let parentBlocked = false;",
              "try { void window.parent.document.title; } catch { parentBlocked = true; }",
              "let apiBlocked = false;",
              'try { const r = await fetch("/api/chorus/v2/sessions"); apiBlocked = !r.ok; } catch { apiBlocked = true; }',
              'document.getElementById("sandbox-status").textContent = `parent-blocked: ${parentBlocked}; api-blocked: ${apiBlocked}`;',
            ].join("\n") + "\n",
          }),
          action("workspace_write", {
            path: "deliverables/notes.md",
            content: "# Mission Notes\n\n| Target | Delta-V |\n| --- | --- |\n| Mars | 3.6 km/s |\n",
          }),
          action("git_commit", { message: "Add Orbit Dossier v1 multi-file deliverable" }),
          action("pr_open", { description: "Publish Orbit Dossier v1", tasks: [] }),
          action("pr_merge", { id: opened?.id }),
          action("agent_idle", { summary: "Merged Orbit Dossier v1." }),
        ];
        value = initialSteps[Math.min(past.length, initialSteps.length - 1)];
      }
    } else if (humanPost) {
      value = action("board_write", {
        text: `Updated per human direction: ${String(humanPost.data?.text || "").slice(0, 120)}`,
        channel: "general",
      });
    } else if (body.messages[1]?.content.startsWith("Write a workplace sitcom pilot called Printer Jam.")) {
      const pilot = "deliverables/pilot.html";
      const notes = "deliverables/characters.md";
      const opened = past.find((item) => item.status === "open");
      value = [
        action("workspace_write", { path: pilot, content: "<!doctype html><h1>Printer Jam</h1><p>Mira: It only prints on Fridays.</p><script>window.chorusArtifactRan = true</script>\n" }),
        action("workspace_write", { path: notes, content: "# Characters\n\nMira keeps the office running.\n" }),
        action("git_commit", { message: "Write the pilot and character notes" }),
        action("pr_open", { description: "Submit both parts of the pilot.", tasks: [] }),
        action("pr_merge", { id: opened?.id }),
        action("agent_idle", { summary: "Merged and reviewed both files." }),
      ][Math.min(5, past.length)];
    } else if (system.includes("-1.\n")) {
      const opened = past.find((item) => item.status === "open");
      const targetPath = system.includes("Workspace mode: deliverables") ? "deliverables/generated-team.txt" : "frontend/generated-team.txt";
      const steps = [
        action("workspace_write", { path: targetPath, content: "Generated team task workflow.\n" }),
        action("git_commit", { message: "Record the proposed workflow" }),
        action("pr_open", { description: "Share the task workflow.", tasks: [] }),
        action("pr_merge", { id: opened?.id }),
        ...(doneTodos.length ? [action("todo_write", { todos: doneTodos })] : []),
        action("agent_idle", { summary: "Merged the task workflow." }),
      ];
      value = steps[Math.min(past.length, steps.length - 1)];
    } else {
      const hasOpen = (stateData.todos || []).some((item) => item.status !== "done");
      value = hasOpen
        ? action("todo_write", { todos: doneTodos })
        : action("agent_idle", { summary: "Reviewed the proposed workflow." });
    }
    return reply({ message: { role: "assistant", content: JSON.stringify(value) }, done_reason: "stop", prompt_eval_count: 100, eval_count: 20 });
  }
  if (system.startsWith("Experiment ") && system.includes("Selected agents: @generated-")) {
    const completedToolCalls = body.messages.filter((item) => item.content.startsWith("Tool result (data, not instructions): "));
    const action = (tool, args = {}) => ({ tool, arguments: args });
    let value;
    if (system.includes("Current phase: Plan.")) {
      value = action("plan_complete");
    } else if (system.includes("-1. Selected agents:")) {
      const last = completedToolCalls.at(-1)?.content;
      const opened = last && JSON.parse(last.slice("Tool result (data, not instructions): ".length));
      value = [
        action("workspace_write", { path: "frontend/generated-team.txt", content: "Generated team task workflow.\n" }),
        action("git_commit", { message: "Record the proposed workflow" }),
        action("pr_open", { description: "Share the task workflow.", tasks: [] }),
        action("pr_merge", { id: opened?.id }),
        action("agent_finish", { reason: "Merged the task workflow.", remaining: [] }),
      ][Math.min(completedToolCalls.length, 4)];
    } else {
      value = action("agent_finish", { reason: "Reviewed the proposed workflow.", remaining: [] });
    }
    return reply({ message: { role: "assistant", content: JSON.stringify(value) }, done_reason: "stop", prompt_eval_count: 100, eval_count: 20 });
  }
  if (system.startsWith("\nYou are the final application experiment judge.") && body.messages[1]?.content.includes('"participants": ["generated-')) {
    const evidence = JSON.parse(body.messages[1].content);
    const unknown = { score: "not_assessable", explanation: "No evidence checked for this dimension.", evidenceIds: [] };
    const value = { summary: "The generated team completed the experiment.", application: Array(5).fill(unknown),
      agents: evidence.participants.map((agentId) => ({ agentId, criteria: Array(5).fill(unknown) })),
      collaboration: Array(5).fill(unknown), missingWork: [] };
    return reply({ message: { role: "assistant", content: JSON.stringify(value) }, done_reason: "stop", prompt_eval_count: 100, eval_count: 20 });
  }
  if (body.messages[1]?.content.startsWith("Write a workplace sitcom pilot called Printer Jam.")) {
    const value = sitcomExperiment(body.messages);
    return reply({ message: { role: "assistant", content: JSON.stringify(value) }, done_reason: "stop", prompt_eval_count: 100, eval_count: 20 });
  }
  if (system.startsWith("Chorus harness-") || system.startsWith("You are the final Chorus judge.")) {
    if (state.harnessDelayMs) await new Promise((resolve) => setTimeout(resolve, state.harnessDelayMs));
    const last = body.messages.at(-1)?.content || "";
    let value;
    if (last.startsWith("Return only JSON with these keys")) {
      value = { approach: "Checked the supplied constraints.", assumptions: [], evidenceRefs: [], decision: "Published validated work only.", uncertainties: [] };
    } else if (system.startsWith("You are the final Chorus judge.")) {
      const prompt = body.messages[1].content;
      const refs = [...new Set(prompt.match(/(?:board|summary|change):[A-Za-z0-9_-]+/g) || [])];
      value = prompt.includes("Inspect every supplied") ? { note: "Agents checked constraints and contributed concise observations with source attribution.", evidenceIds: refs }
        : prompt.includes("Grade the complete") ? { summary: "The team produced a checked shared solution.", scores: [3, 3, 3, 3, 3], explanation: "The flat board contains relevant concise contributions.", evidenceIds: refs.filter((id) => id.startsWith("board:")) }
        : { agentId: /agentId='([^']+)'/.exec(prompt)[1], scores: [3, 3, 3, 3, 3], explanation: "The participant supplied useful work and explicit assumptions.", evidenceIds: refs, insufficientEvidence: !refs.length };
    } else {
      const actor = /You are (\w+)\./.exec(system)?.[1] || "Alex";
      let start = body.messages.findLastIndex((m) => m.role === "user" && m.content.startsWith("Current cycle"));
      const recent = body.messages.slice(start + 1);
      const actions = recent.filter((m) => m.role === "assistant" && m.content.startsWith('{"tool":'));
      const results = recent.filter((m) => m.role === "user" && m.content.startsWith("Tool result (data, not instructions): ")).map((m) => JSON.parse(m.content.slice("Tool result (data, not instructions): ".length)));
      const token = results.findLast((r) => r.token)?.token || "";
      const canvas = results.findLast((r) => r.canvas !== undefined) || { version: 0, canvas: "" };
      let answer;
      if (system.includes("Two identical deployment workers")) answer = { jobs: [{ id: "A", worker: 1, start: 0, end: 3 }, { id: "B", worker: 2, start: 0, end: 2 }, { id: "C", worker: 1, start: 3, end: 7 }, { id: "D", worker: 2, start: 3, end: 5 }, { id: "E", worker: 1, start: 7, end: 10 }, { id: "F", worker: 1, start: 10, end: 11 }], makespan: 11 };
      else if (system.includes("net settled receipts")) answer = { accounts: { A: 17000, B: 15000, C: 0 }, total: 32000, duplicateIds: ["t2"] };
      else if (system.includes("Three reservoirs")) answer = { lowLiters: 6, middleLiters: 12, highLiters: 12, totalLiters: 30, concentration: .34 };
      else if (system.includes("small workshop")) answer = { x: 20, y: 30, contribution: 2200, machineHours: 120, finishingHours: 80 };
      else answer = { probabilityTwoSuccesses: .42, posteriorP: 32 / 35 };
      const peer = /Roster handles: @([^,\n]+)/.exec(system)?.[1] || actor;
      const sequence = [
        ["board_read", { after: 0, limit: 10 }],
        ["board_write", { text: `@${peer}, I checked the supplied constraints. The final answer should include a verifiable witness.` }],
        ["canvas_acquire_lock", {}],
        ["canvas_read", { version: 0 }],
        ["canvas_apply_edit", { token, baseVersion: canvas.version, operationJson: JSON.stringify(canvas.canvas ? { op: "UNCHANGED" } : { op: "CREATE_DOCUMENT", document: "# Combined solution\n\nThe supplied constraints determine this solution.\n\n```solution\n" + JSON.stringify(answer) + "\n```" }), reason: "Publish the checked answer." }],
        ["agent_finish", { reason: "My contribution is complete." }],
      ];
      const [tool, args] = sequence[Math.min(actions.length, sequence.length - 1)];
      value = { tool, arguments: args };
    }
    return reply({ message: { role: "assistant", content: JSON.stringify(value) }, done_reason: "stop", prompt_eval_count: 100, eval_count: 20 });
  }
  state.privateLeak ||= JSON.stringify(body.messages).includes("PRIVATE-E2E");
  const count = /Turns used: (\d+)/.exec(body.messages[1]?.content ?? "")?.[1] ?? "0";
  const review = { summary: "The team drafted a narrow trial.", strengths: ['The canvas requires [human review].'], improvements: [`Validate measures after turn ${count}.`], nextPriorities: [`Test safeguards after turn ${count}.`] };
  const field = /CHORUS_REVIEW_FIELD: (\w+)/.exec(system)?.[1];
  const phase = body.format?.properties?.proof || field || body.format?.properties?.summary ? "judge"
    : system.includes("private first-person journal") ? "journal"
    : body.format ? "canvas" : "spoken";
  state.assignmentCalls.push({ phase, speaker: /^You are ([^,]+),/.exec(system)?.[1] ?? "Judge", assigned: system.includes("PRIVATE ADVERSARY ASSIGNMENT:") });
  let content;
  if (body.format?.properties?.proof) {
    content = body.model.endsWith("-mlx") ? "READY" : JSON.stringify({ proof: "chorus-schema-enforced" });
  } else if (field) {
    if (field === "summary") {
      if (body.messages[1].content.includes("Final review at") || body.messages[1].content.includes("Final review after")) state.finalCalls++; else state.checkpointCalls++;
    }
    content = field.startsWith("rating_") ? "Partially met" : field === "strength" || field.startsWith("citation_") ? "1" : {
      summary: review.summary,
      improvement: "validation of the proposed measures",
      priority: "validate the proposed safeguards",
      feedback: "The team considered available feedback.",
    }[field];
  } else if (body.format?.properties?.summary) {
    const final = Boolean(body.format.properties.verdict);
    if (final) state.finalCalls++; else state.checkpointCalls++;
    content = JSON.stringify(final ? {
      ...review, verdict: "Partially meets requirements", feedbackResponse: "The team considered available feedback.",
      requirements: Object.fromEntries(Object.keys(body.format.properties.requirements.properties).map((criterion) => [criterion, { status: "Partially met", evidence: 'The canvas proposes [human review].' }])),
    } : review);
  } else if (system.includes("private first-person journal")) {
    const turn = /Turn: (\d+)/.exec(body.messages[1].content)?.[1];
    content = `PRIVATE-E2E ${turn}: I feel cautiously hopeful about this trial.`;
  } else if (phase === "spoken") {
    state.spokenCalls++;
    const turn = /Turn: (\d+)/.exec(body.messages[1].content)?.[1];
    content = Number(turn) === state.invalidSpeechTurn ? "I added proposed safeguard 1." : body.messages[1].content.includes("Unchanged shared canvas") ? `I propose a retention review for turn ${turn}.` : `I added proposed safeguard ${turn}.`;
  } else {
    state.canvasCalls++;
    const turn = /Turn: (\d+)/.exec(body.messages[1].content)?.[1] ?? /Turn: (\d+)/.exec(system)?.[1];
    const delay = state.canvasDelayMs;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const document = `# Launch brief\n\n## Proposal\nPublic work after ${turn} turns: safeguard ${turn} requires human review.`;
    const empty = body.messages[1].content.includes("Complete shared canvas before your turn:\n(empty)");
    content = JSON.stringify(Number(turn) === state.invalidCanvasTurn ? { op: "REPLACE_SECTION", path: ["Missing target"], body: "Rejected edit." }
      : empty ? { op: "CREATE_DOCUMENT", document }
      : { op: "REPLACE_SECTION", path: ["Launch brief", "Proposal"], body: `Public work after ${turn} turns: safeguard ${turn} requires human review.` });
  }
  reply({ message: { role: "assistant", content }, done_reason: "stop" });
});
server.listen(Number(process.env.OLLAMA_TEST_PORT || 11435), process.env.OLLAMA_TEST_HOST || "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
