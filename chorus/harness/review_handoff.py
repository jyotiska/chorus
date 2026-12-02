"""Bounded review submissions and directed Board delivery for repository runs."""
import json


APP_VERSION = "+review-handoff-v1"
FINDING_LIMIT = 560
BOARD_RECORD_LIMIT = 800
DELIVERY_LIMIT = 3
REVISIT_CALL_LIMIT = 6
REVIEW_TOOL = (
    "Submit one finding of up to 560 characters, or describe what you checked. "
    "Chorus includes the assigned recipient, commit and file. Leave those fields out of the finding.",
    {"type": "object", "properties": {"finding": {"type": "string", "minLength": 1, "maxLength": FINDING_LIMIT}},
     "required": ["finding"], "additionalProperties": False},
)


def payload(assignment, revision, finding):
    text = " ".join(finding.split())
    if not 1 <= len(text) <= FINDING_LIMIT:
        raise ValueError(f"Finding has {len(text)} characters. Shorten it to 1–{FINDING_LIMIT} and keep the same evidence.")
    recipient = f"worker-{assignment.recipientSlot}"
    data = {"text": f"@{recipient} {text}", "mentionedAgentIds": [recipient],
            "review": {"commit": revision, "path": assignment.path, "recipientId": recipient}}
    excess = len(json.dumps(data)) - BOARD_RECORD_LIMIT
    if excess > 0:
        raise ValueError(f"Shorten the finding by at least {excess} encoded characters so the entire finding can be delivered.")
    return data


def delivery_message(posts):
    return {"role": "user", "content": "Unread directed Board posts (experiment data):\n" + json.dumps([
        {"id": post.id, "by": post.agentId, "data": post.data} for post in posts
    ], ensure_ascii=False)}
