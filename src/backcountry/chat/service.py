"""One chat turn: facts in, a checked reply and (maybe) a validated proposal out. Nothing is run or saved."""

import json

from backcountry.chat.facts import fact_sheet
from backcountry.chat.grounding import CANT_ANSWER, check_reply
from backcountry.chat.models import ChatModel
from backcountry.chat.proposal import RESPONSE_SCHEMA, SYSTEM_PROMPT, ProposalError, apply_changes, plain_level_ask
from backcountry.scoring import M_PER_MI

NO_CHANGE = "That wouldn't change any setting."
HISTORY = 6  # earlier messages sent along with the new one
HISTORY_ITEM_CHARS = 2000  # ...each cut to this (a phone can't type more; a flood shouldn't fill the model's window)


def trail_names(tg) -> list[str]:
    return sorted({d["name"] for *_, d in tg.graph.edges(data=True) if d.get("name")})


def start_names(region) -> list[dict]:
    return [{"id": th["id"], "name": th.get("name") or th["id"]} for th in region.trailheads]


def _history(history: list[dict]) -> list[dict]:
    kept = [{"role": h["role"], "content": str(h.get("text") or "").strip()[:HISTORY_ITEM_CHARS]} for h in history
            if isinstance(h, dict) and h.get("role") in ("user", "assistant")]
    return [m for m in kept if m["content"]][-HISTORY:]


def chat_turn(model: ChatModel, run: dict, n: int, message: str, history: list[dict], trails: list[str], starts: list[dict]) -> dict:
    facts = fact_sheet(run, n, trails, starts)
    answer = model.complete(f"{SYSTEM_PROMPT}\n\nFACTS\n{facts}", [*_history(history), {"role": "user", "content": message}],
                            RESPONSE_SCHEMA)
    kind, reply, changes = answer["kind"], answer["reply"].strip(), answer.get("changes") or {}
    proposal = note = None
    camps = [cp["dist_m"] / M_PER_MI for cp in ((run["candidates"][n - 1].get("plan") or {}).get("camps") or [])]
    if kind == "change" and not changes:
        note = "No setting change was proposed; try saying what to change."
    elif kind == "change":
        proposal, note = _propose(run, changes, trails, starts, camps)
    asked = None if proposal is not None else plain_level_ask(message, (run["request"].get("nights") or 0) + 1)
    if asked is not None:  # the model said levels can't be changed (they can), or its change failed
        level_proposal, level_note = _propose(run, asked, trails, starts, camps)
        if level_proposal is not None:
            kind, changes, reply, proposal, note = "change", asked, _level_reply(asked), level_proposal, None
        elif level_note != NO_CHANGE:  # it can't be searched for as the trip is set: say why, not that levels can't change
            kind, changes, note = "change", asked, level_note
            reply = "That level can't be searched for with the trip's other settings as they are."
    ok, reasons = check_reply(reply, f"{facts}\n{json.dumps(changes)}",  # numbers in the proposal may be quoted
                              check_levels=kind != "change")  # a change reply names target levels, not computed ones
    withheld = None
    if not ok:
        withheld = reasons[0]
        reply = "" if proposal else CANT_ANSWER
    return {"reply": reply, "kind": kind, "proposal": proposal, "note": note, "withheld": withheld, "model": model.name}


def _propose(run: dict, changes: dict, trails: list[str], starts: list[dict], camps: list[float]):
    """(proposal, note): the changed settings, checked by the engine's own request, or why they can't be used."""
    try:
        request, lines = apply_changes(run["request"], changes, trails, starts, current_camps=camps)
    except ProposalError as e:
        return None, str(e)
    return ({"request": request, "changes": lines}, None) if lines else (None, NO_CHANGE)


def _level_reply(changes: dict) -> str:
    """What the app says for a level it proposes itself: only the asked-for targets, no route facts."""
    an = lambda level: ("an " if level[0] in "aeiou" else "a ") + level  # noqa: E731
    if "level" in changes:
        return f"This looks for {an(changes['level'])} trip. Running it searches for one."
    days = [d["day"] for d in changes["days"]]
    which = f"day {days[0]}" if len(days) == 1 else "days " + ", ".join(map(str, days[:-1])) + f" and {days[-1]}"
    return f"This looks for a route with {which} at {an(changes['days'][0]['level'])} level. Running it searches for one."
