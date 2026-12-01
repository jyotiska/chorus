"""Summarize immutable record metadata for an application judge."""
from collections import deque


def frozen_evidence_inventory(repo, state, *, include_build_anchors=False):
    """Count frozen activity and retain bounded citation examples for the report."""
    through = state.experiment.frozen.evidenceThrough

    def records(kind):
        after = 0
        while True:
            page = repo.page(state.id, kind, after, 100, through=through)
            yield from page.records
            if not page.hasMore:
                return
            after = page.cursor

    workers = {
        worker.agentId: {"planCalls": 0, "buildCalls": 0, "planToolRecords": 0, "buildToolRecords": 0, "unlinkedToolRecords": 0}
        for worker in state.workers
    }
    totals = dict.fromkeys(("planCompletions", "boardPosts", "specEdits", "commitRecords", "mergedPrRecords", "prReviewRecords"), 0)
    call_phases = {}
    for record in records("call"):
        if record.agentId in workers and record.data.get("phase") in ("plan", "build"):
            phase = record.data["phase"]
            call_phases[record.id] = (phase, record.agentId)
            workers[record.agentId][f"{phase}Calls"] += 1

    for record in records("tool"):
        if record.agentId in workers:
            phase, actor = call_phases.get(record.data.get("modelCallId"), (None, None))
            key = f"{phase}ToolRecords" if actor == record.agentId else "unlinkedToolRecords"
            workers[record.agentId][key] += 1

    plan_end = 0
    for record in records("plan_completion"):
        if record.agentId in workers:
            totals["planCompletions"] += 1
            plan_end = record.sequence
            workers[record.agentId]["planCompletion"] = f"plan_completion:{record.sequence}"

    directed_posts = deque(maxlen=3)
    for record in records("board"):
        if record.agentId in workers:
            totals["boardPosts"] += 1
            reference = f"board:{record.sequence}"
            if record.sequence < plan_end:
                workers[record.agentId]["planBoardPost"] = reference
            mentions = [agent for agent in record.data.get("mentionedAgentIds", []) if agent in workers]
            if mentions:
                directed_posts.append({"id": reference, "author": record.agentId, "mentions": mentions[:3]})

    for record in records("change"):
        if record.agentId in workers:
            totals["specEdits"] += 1
            if record.sequence < plan_end:
                workers[record.agentId]["planSpecEdit"] = f"change:{record.sequence}"
            elif include_build_anchors:
                workers[record.agentId]["buildSpecEdit"] = f"change:{record.sequence}"

    for record in records("commit"):
        if record.agentId in workers:
            totals["commitRecords"] += 1
            if include_build_anchors:
                workers[record.agentId]["commit"] = f"commit:{record.sequence}"

    for record in records("pr"):
        if record.agentId in workers:
            status = record.data.get("status")
            if status == "merged":
                totals["mergedPrRecords"] += 1
                workers[record.agentId]["mergedPr"] = f"pr:{record.sequence}"
            elif status == "review":
                totals["prReviewRecords"] += 1
                if include_build_anchors:
                    workers[record.agentId]["prReview"] = f"pr:{record.sequence}"

    return {"through": through, "totals": totals, "workers": workers, "directedBoardExamples": list(directed_posts)}
