"""Turns a chef's free-typed bazaar list into clean lines, each assigned to a shop.

Two parsers:
- AI (Google Gemini, free tier) when GEMINI_API_KEY is set: understands Bangla, Banglish, typos.
- Rules: offline fallback, used when there is no key or the AI call fails.

Owner-approved item->shop mappings (BazaarItemRoute) always win over a guess.
"""
import difflib
import json
import logging
import os
import re
from typing import Dict, List, Optional

from app.services.bangla import ITEM_BN, dict_bn, has_bangla, has_latin

log = logging.getLogger("easypos.bazaar")

AI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
# Tried in order when the main model is busy (503), rate-limited (429) or missing (404).
FALLBACK_MODELS = [m.strip() for m in os.getenv("GEMINI_FALLBACK_MODELS", "gemini-3.5-flash-lite,gemini-3.1-flash-lite").split(",") if m.strip()]
_RETRYABLE = {404, 429, 500, 503, 504}


def gemini_generate(client, contents, config):
    """generate_content on the main model, then each fallback model if Google says busy/limited."""
    from google.genai import errors
    models = list(dict.fromkeys([AI_MODEL] + FALLBACK_MODELS))
    for i, model in enumerate(models):
        try:
            return client.models.generate_content(model=model, contents=contents, config=config)
        except errors.APIError as e:
            if getattr(e, "code", None) in _RETRYABLE and i < len(models) - 1:
                log.warning("Gemini %s failed (%s), trying %s", model, getattr(e, "code", "?"), models[i + 1])
                continue
            raise

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")

# alias -> canonical unit
_UNITS = {
    "kg": "kg", "kgs": "kg", "kilo": "kg", "keji": "kg", "kj": "kg", "কেজি": "kg",
    "g": "g", "gm": "g", "gms": "g", "gram": "g", "gr": "g", "গ্রাম": "g",
    "l": "ltr", "lt": "ltr", "ltr": "ltr", "litre": "ltr", "liter": "ltr", "লিটার": "ltr",
    "ml": "ml",
    "pc": "pcs", "pcs": "pcs", "piece": "pcs", "pieces": "pcs", "ta": "pcs", "ti": "pcs", "টা": "pcs", "টি": "pcs", "pis": "pcs",
    "tray": "tray", "trays": "tray", "ট্রে": "tray",
    "dozen": "dozen", "dz": "dozen", "ডজন": "dozen",
    "hali": "hali", "হালি": "hali",
    "packet": "packet", "pkt": "packet", "pack": "packet", "packets": "packet", "প্যাকেট": "packet",
    "bottle": "bottle", "btl": "bottle", "বোতল": "bottle",
    "can": "can", "box": "box", "bag": "bag", "bosta": "bag", "বস্তা": "bag",
    "bundle": "bundle", "aati": "bundle", "আঁটি": "bundle", "jar": "jar", "tin": "tin",
}

_NUM = r"(\d+(?:\.\d+)?)"
_UNIT_ALT = "|".join(sorted((re.escape(u) for u in _UNITS), key=len, reverse=True))
# quantity + optional unit, anywhere in the line ("12kg", "12 kg", "2 tray", "5")
# a number glued to the end of a word ("7up", "B12") is part of the name; "x2" / "×2" are handled first
_QTY_RE = re.compile(rf"(?<![\wঀ-৿.]){_NUM}\s*({_UNIT_ALT})?(?![\wঀ-৿])", re.IGNORECASE)
_TIMES_RE = re.compile(r"(?<!\w)[x×]\s*(?=\d)", re.IGNORECASE)
_BULLET_RE = re.compile(r"^\s*(?:[-*•▪·]+\s*|\d+[.)]\s+|[a-z]\)\s+)", re.IGNORECASE)


def normalize_key(name: str) -> str:
    s = (name or "").translate(_BN_DIGITS).lower()
    s = re.sub(r"[^\wঀ-৿ ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def item_key_from_text(text: str) -> str:
    """The chef's own words for an item, without quantity and unit ("peyaj 5kg" -> "peyaj")."""
    return normalize_key(_QTY_RE.sub(" ", _TIMES_RE.sub(" ", (text or "").translate(_BN_DIGITS))))


# Spoken Bangla numbers (voice typing writes words, not digits): "পাঁচ কেজি" -> "5 কেজি"
_BN_NUM_WORDS = {
    "এক": 1, "দুই": 2, "দু": 2, "তিন": 3, "চার": 4, "পাঁচ": 5, "ছয়": 6, "ছয়": 6, "সাত": 7, "আট": 8,
    "নয়": 9, "নয়": 9, "দশ": 10, "এগারো": 11, "বারো": 12, "তেরো": 13, "চৌদ্দ": 14, "পনেরো": 15,
    "ষোলো": 16, "সতেরো": 17, "আঠারো": 18, "উনিশ": 19, "বিশ": 20, "কুড়ি": 20, "পঁচিশ": 25,
    "ত্রিশ": 30, "চল্লিশ": 40, "পঞ্চাশ": 50, "একশো": 100, "একশ": 100,
    "আধা": 0.5, "আধ": 0.5, "দেড়": 1.5, "দেড়": 1.5, "আড়াই": 2.5, "আড়াই": 2.5,
}
_NUMWORD_RE = re.compile(
    "(?<![\u0980-\u09FF])(" + "|".join(sorted(map(re.escape, _BN_NUM_WORDS), key=len, reverse=True))
    + ")(টা|টি)?(?![\u0980-\u09FF])")


def _spoken_numbers(s: str) -> str:
    def rep(m):
        n = _BN_NUM_WORDS[m.group(1)]
        return f"{n:g}" + (" pcs" if m.group(2) else "")
    return _NUMWORD_RE.sub(rep, s)


def _split_spoken(chunk: str) -> List[str]:
    """One spoken line often holds several items: "peyaj 5 kg roshun 1 kg" -> two items.
    Only splits when the line has two or more quantities with units."""
    with_unit = [m for m in _QTY_RE.finditer(_TIMES_RE.sub(" ", chunk)) if m.group(2)]
    if len(with_unit) < 2:
        return [chunk]
    out, start = [], 0
    for m in with_unit[:-1]:
        out.append(chunk[start:m.end()])
        start = m.end()
    out.append(chunk[start:])
    return [c.strip(" .-:\t") for c in out if c.strip(" .-:\t")]


def _split_entries(text: str) -> List[str]:
    text = _spoken_numbers((text or "").translate(_BN_DIGITS))
    parts = []
    for raw_line in text.splitlines():
        for chunk in re.split(r"[,;،।]|\s+\+\s+", raw_line):
            chunk = _BULLET_RE.sub("", chunk).strip(" .-:\t")
            if chunk:
                parts.extend(_split_spoken(chunk))
    return parts


def _match_shop_by_hint(name_key: str, shops: List[Dict]) -> Optional[int]:
    """Match an item against each shop's 'sells' keywords."""
    best, best_score = None, 0.0
    for s in shops:
        for kw in re.split(r"[,/\n]+", s.get("sells") or ""):
            kw = normalize_key(kw)
            if not kw:
                continue
            if kw in name_key.split() or kw == name_key:
                return s["id"]
            score = difflib.SequenceMatcher(None, kw, name_key).ratio()
            if score > best_score:
                best, best_score = s["id"], score
    return best if best_score >= 0.82 else None


def _match_route(name_key: str, routes: Dict[str, Dict]):
    """Returns (route, exact). A close-but-not-exact match is only trusted for the shop,
    never for the name, so "chicken breast boneless" is not turned into "chicken breast"."""
    if name_key in routes:
        return routes[name_key], True
    close = difflib.get_close_matches(name_key, list(routes.keys()), n=1, cutoff=0.85)
    return (routes[close[0]], False) if close else (None, False)


def _split_qty(entry: str):
    """'chicken breast boneless 5 kg' -> ('chicken breast boneless', 5.0, 'kg'). The words are kept as typed."""
    qty, unit, name = None, "", entry
    clean = _TIMES_RE.sub(" ", (entry or "").translate(_BN_DIGITS))
    m = _QTY_RE.search(clean)
    if m:
        qty = float(m.group(1))
        unit = _UNITS.get((m.group(2) or "").lower(), (m.group(2) or "").lower())
        name = clean[: m.start()] + " " + clean[m.end():]
    name = re.sub(r"\s+", " ", name).strip(" -:=,.")
    return name, qty, unit


def _cap(name: str) -> str:
    return name[:1].upper() + name[1:]


def _drop_spelling_note(reason: Optional[str]) -> Optional[str]:
    parts = [p for p in (reason or "").split("; ") if p and not p.startswith("Spelling fixed")]
    return "; ".join(parts) or None


def _bangla_vocab(routes: Dict[str, Dict]) -> Dict[str, str]:
    """Correctly spelled Bangla item names -> English name: the owner's approved items, then the dictionary."""
    vocab: Dict[str, str] = {}
    for en, bn in ITEM_BN.items():
        vocab.setdefault(normalize_key(bn), _cap(en))
    for r in routes.values():
        if r.get("name_bn") and r.get("display_name") and has_latin(r["display_name"]):
            vocab[normalize_key(r["name_bn"])] = r["display_name"]
    return vocab


def _fix_bangla_spelling(ln: Dict, routes: Dict[str, Dict]):
    """Without the AI: "পিয়াজ" -> "পেঁয়াজ" (Onion) by closeness to known Bangla item names."""
    if ln.get("name_bn") and ln["name_bn"] != ln["name"]:
        return  # the AI already corrected it
    typed = normalize_key(ln["name"])
    vocab = _bangla_vocab(routes)
    if typed in vocab:
        ln["name_bn"], ln["name"] = ln["name"], vocab[typed]
        return
    close = difflib.get_close_matches(typed, list(vocab.keys()), n=1, cutoff=0.75)
    if not close:
        return
    fixed = close[0]
    bn = next((r["name_bn"] for r in routes.values() if r.get("name_bn") and normalize_key(r["name_bn"]) == fixed), None)
    bn = bn or next(v for v in ITEM_BN.values() if normalize_key(v) == fixed)
    typed_text = ln["name"]
    ln["name_bn"], ln["name"] = bn, vocab[fixed]
    ln["flagged"] = True
    ln["flag_reason"] = "; ".join(filter(None, [ln.get("flag_reason"), f'Spelling fixed: chef wrote "{typed_text}"']))


def rule_parse(text: str, shops: List[Dict], routes: Dict[str, Dict]) -> List[Dict]:
    lines = []
    for entry in _split_entries(text):
        name, qty, unit = _split_qty(entry)
        if not name:
            continue
        lines.append({
            "name": _cap(name),
            "name_bn": None,
            "qty": qty,
            "unit": unit,
            "shop_id": None,
            "flagged": False,
            "flag_reason": None,
            "original_text": entry,
        })
    return lines


_SYSTEM = """You sort a café chef's daily bazaar (market purchase) list into clean lines and assign each line to the shop that supplies it.

The chef types the way they write in WhatsApp: English, Bangla, or Banglish, with spelling mistakes, missing units, and several items per line. Bangladeshi market words are common: peyaj/piyaj = onion, roshun = garlic, ada = ginger, alu = potato, morich = chili, dim = egg, murgi = chicken, gorur mangsho = beef, chal = rice, dal = lentils, tel = oil, chini = sugar, lobon = salt, dudh = milk, hali = 4 pieces.

For each item:
- name:
  - If the chef typed the item in English letters (English or Banglish): the item EXACTLY as typed, with only the quantity and unit taken out. Do not shorten, rename, translate, correct, or reword it. Keep every word: brand, size, cut, type, colour, "boneless", "fresh", "small" and so on. "chicken breast boneless skinless 5kg" -> "chicken breast boneless skinless". "murgi 12 kg" -> "murgi".
  - If the chef typed it in Bangla script: the item's plain English name with every detail kept, so the owner can read it. "দেশি পিয়াজ ৫ কেজি" -> "Local onion".
- name_bn: the full item name in correctly spelled Bangla script, the way a Bangladeshi shopkeeper writes it. Keep every detail; do not drop words. Write brand names in Bangla letters (e.g. "নিউটেলা"). If the chef typed in Bangla, keep their words but fix spelling mistakes only (e.g. পিয়াজ -> পেঁয়াজ, রসুম -> রসুন, কাচা মরিচ -> কাঁচা মরিচ, মুরগী -> মুরগি). Chefs often misspell, so read the word by its sound and meaning.
- qty: the number, or null if the chef gave none.
- unit: kg, g, ltr, ml, pcs, tray, dozen, hali, packet, bottle, can, box, bag, bundle, or "" if none.
- shop_id: the shop that sells it. Use the known items first. Otherwise read each shop's name and what it sells, and use common sense about product types: a shop that sells "vegetables" also gets tomato, capsicum or coriander even if they aren't listed word for word; "meat" covers chicken, beef and mutton; a grocery (mudi) shop gets rice, dal, oil, spices, sugar and packaged goods. Always pick the single most likely shop. Use null only when no shop could reasonably sell it.
- unsure: true only when something doesn't make sense and a person should check it: you can't tell what the item is, the quantity looks wrong (e.g. 50 kg of salt for a café, or no quantity), or two shops fit equally well. Say what to check in reason, in a few plain English words. Otherwise false and reason "".
- original_text: the chef's exact words for this item, copied character for character, including the quantity.

Do not invent items, merge different items, or drop any. A line that is only a note (like "urgent" or "before 10am") is not an item."""

_SCHEMA = {
    "type": "object",
    "properties": {
        "lines": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "name_bn": {"type": "string"},
                    "qty": {"anyOf": [{"type": "number"}, {"type": "null"}]},
                    "unit": {"type": "string"},
                    "shop_id": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
                    "unsure": {"type": "boolean"},
                    "reason": {"type": "string"},
                    "original_text": {"type": "string"},
                },
                "required": ["name", "name_bn", "qty", "unit", "shop_id", "unsure", "reason", "original_text"],
            },
        }
    },
    "required": ["lines"],
}


AI_TIMEOUT_MS = int(os.getenv("GEMINI_TIMEOUT_MS", "120000"))  # runs in the background, so no proxy limit applies
# Last Gemini problem, shown to the owner on the Bazaar screen so a bad key / quota isn't silent.
LAST_AI_ERROR: Dict[str, Optional[str]] = {"message": None, "at": None}


def note_ai_error(msg: Optional[str]):
    from datetime import datetime, timezone
    LAST_AI_ERROR["message"] = (str(msg)[:300] if msg else None)
    LAST_AI_ERROR["at"] = datetime.now(timezone.utc).isoformat() if msg else None


def ai_available() -> bool:
    return bool(os.getenv("GEMINI_API_KEY"))


def ai_parse(text: str, shops: List[Dict], routes: Dict[str, Dict]) -> Optional[List[Dict]]:
    """Returns parsed lines, or None if the AI is unavailable or failed (caller falls back)."""
    if not ai_available():
        return None
    try:
        from google import genai
        from google.genai import types, errors
    except ImportError:
        log.warning("google-genai package not installed; using rule parser")
        return None

    shop_info = [{"id": s["id"], "name": s["name"], "sells": s.get("sells") or ""} for s in shops]
    known = [{"item": r["display_name"], "shop_id": r["shop_id"]} for r in list(routes.values())[:400]]
    user_msg = (
        f"Shops:\n{json.dumps(shop_info, ensure_ascii=False)}\n\n"
        f"Known items (approved before):\n{json.dumps(known, ensure_ascii=False)}\n\n"
        f"Chef's list:\n<list>\n{text}\n</list>"
    )
    try:
        client = genai.Client(
            api_key=os.getenv("GEMINI_API_KEY"),
            http_options=types.HttpOptions(timeout=AI_TIMEOUT_MS),  # milliseconds
        )
        resp = gemini_generate(
            client,
            contents=user_msg,
            config=types.GenerateContentConfig(
                system_instruction=_SYSTEM,
                response_mime_type="application/json",
                response_json_schema=_SCHEMA,
                temperature=0,
            ),
        )
        raw = resp.text or ""
    except errors.APIError as e:
        # 429 = free-tier limit reached; anything else = bad key, bad model name, outage
        log.warning("Bazaar AI (Gemini) error %s: %s", getattr(e, "code", "?"), getattr(e, "message", e))
        note_ai_error(f"Gemini error {getattr(e, 'code', '?')}: {getattr(e, 'message', e)}")
        return None
    except Exception as e:  # network errors, timeouts
        log.warning("Bazaar AI (Gemini) unreachable: %s", e)
        note_ai_error(f"Gemini unreachable or too slow: {e}")
        return None

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        log.error("Bazaar AI returned unreadable output: %s", e)
        note_ai_error("Gemini returned unreadable output")
        return None
    note_ai_error(None)

    valid_ids = {s["id"] for s in shops}
    raw_key = normalize_key(text)
    out = []
    for ln in data.get("lines", []):
        name = (ln.get("name") or "").strip()
        ai_name = name
        original = (ln.get("original_text") or "").strip()
        # Guard: if the AI's "original_text" really is the chef's words, take the name straight from them,
        # so the AI can never shorten or reword what was typed.
        bangla_typed = None
        if original and normalize_key(original) and normalize_key(original) in raw_key:
            typed, _, _ = _split_qty(original)
            if typed and (has_latin(typed) or not has_latin(ai_name)):
                name = _cap(typed)  # typed in English letters: keep exactly as typed
            elif typed:
                bangla_typed = typed  # typed in Bangla: show the AI's English name, send corrected Bangla
        if not name:
            continue
        shop_id = ln.get("shop_id") if ln.get("shop_id") in valid_ids else None
        qty = ln.get("qty")
        name_bn = (ln.get("name_bn") or "").strip()
        if not has_bangla(name_bn) and has_bangla(name):
            name_bn = name
        reason = (ln.get("reason") or "").strip()
        unsure = bool(ln.get("unsure"))
        if bangla_typed and has_bangla(name_bn) and normalize_key(name_bn) != normalize_key(bangla_typed):
            unsure, reason = True, "; ".join(filter(None, [reason, f'Spelling fixed: chef wrote "{bangla_typed}"']))
        out.append({
            "name": name,
            "name_bn": name_bn if has_bangla(name_bn) else None,
            "qty": float(qty) if isinstance(qty, (int, float)) and qty > 0 else None,
            "unit": _UNITS.get((ln.get("unit") or "").lower(), (ln.get("unit") or "").lower()),
            "shop_id": shop_id,
            "flagged": unsure,
            "flag_reason": reason or None,
            "original_text": (ln.get("original_text") or "")[:200],
            "_hint": ai_name,  # AI's English word: only used to pick a shop, never shown or sent
        })
    return out


def parse_requisition(text: str, shops: List[Dict], routes: Dict[str, Dict], use_ai: bool = True):
    """Returns (lines, parser_name). Every line gets a shop or a flag."""
    lines = ai_parse(text, shops, routes) if use_ai else None
    parser = "ai"
    if lines is None:
        lines, parser = rule_parse(text, shops, routes), "rules"

    for ln in lines:
        key = normalize_key(ln["name"])
        route, exact = _match_route(key, routes)
        if not exact:
            r2, e2 = _match_route(item_key_from_text(ln.get("original_text") or ""), routes)
            if r2 and (e2 or not route):
                route, exact = r2, e2
        bangla_only = has_bangla(ln["name"]) and not has_latin(ln["name"])
        if not exact and bangla_only:
            _fix_bangla_spelling(ln, routes)
        if route:
            # Owner-approved shop beats any guess. English the chef typed is never replaced.
            ln["shop_id"] = route["shop_id"]
            if exact:
                ln["shop_source"] = "learned"
                if route.get("name_bn"):
                    ln["name_bn"] = route["name_bn"]  # the owner's approved Bangla for this exact item
                if bangla_only and route.get("display_name"):
                    ln["name"] = route["display_name"]  # a Bangla spelling the owner already approved
                    ln["flag_reason"] = _drop_spelling_note(ln.get("flag_reason"))
                    ln["flagged"] = bool(ln["flag_reason"])
                ln["unit"] = ln["unit"] or (route.get("unit") or "")
        elif ln["shop_id"] is None and normalize_key(ln["name"]) in routes:
            ln["shop_id"], ln["shop_source"] = routes[normalize_key(ln["name"])]["shop_id"], "learned"
        elif ln["shop_id"] is None:
            ln["shop_id"] = _match_shop_by_hint(normalize_key(ln["name"]), shops)
            if ln["shop_id"] is None and ln.get("_hint"):
                ln["shop_id"] = _match_shop_by_hint(normalize_key(ln["_hint"]), shops)
        ln.pop("_hint", None)
        if ln["shop_id"] is not None and not ln.get("shop_source"):
            ln["shop_source"] = "guess"

        if not ln.get("name_bn"):
            ln["name_bn"] = ln["name"] if has_bangla(ln["name"]) else dict_bn(ln["name"])
        reasons = [ln["flag_reason"]] if ln.get("flag_reason") else []
        if ln["shop_id"] is None:
            reasons.append("No shop found: pick one")
        if ln["qty"] is None:
            reasons.append("No quantity")
        if reasons:
            ln["flagged"] = True
            ln["flag_reason"] = "; ".join(dict.fromkeys(reasons))
    return lines, parser
