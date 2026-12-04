"""Bangla text for shop messages: item names, units, numbers and dates.

Order of sources for an item's Bangla name:
1. what the owner approved before (BazaarItemRoute.name_bn)
2. the AI parse (Gemini returns name_bn)
3. the built-in dictionary below
4. a Gemini translate call for whatever is still missing
"""
import json
import logging
import os
import re
from typing import Dict, Iterable, Optional

log = logging.getLogger("easypos.bazaar")

_TO_BN_DIGITS = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")

UNIT_BN = {
    "kg": "কেজি", "g": "গ্রাম", "ltr": "লিটার", "ml": "মিলি", "pcs": "পিস", "tray": "ট্রে",
    "dozen": "ডজন", "hali": "হালি", "packet": "প্যাকেট", "bottle": "বোতল", "can": "ক্যান",
    "box": "বক্স", "bag": "বস্তা", "bundle": "আঁটি", "jar": "জার", "tin": "টিন",
}

MONTH_BN = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই",
            "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"]

# English / Banglish word -> Bangla. Keys are lowercase; multi-word keys are checked first.
ITEM_BN = {
    # meat, fish, eggs
    "chicken breast": "মুরগির বুকের মাংস", "chicken wings": "মুরগির উইংস", "chicken": "মুরগি",
    "murgi": "মুরগি", "murgir mangsho": "মুরগির মাংস", "broiler": "ব্রয়লার মুরগি",
    "egg": "ডিম", "eggs": "ডিম", "dim": "ডিম", "beef": "গরুর মাংস", "gorur mangsho": "গরুর মাংস",
    "mutton": "খাসির মাংস", "khasi": "খাসির মাংস", "fish": "মাছ", "mach": "মাছ", "prawn": "চিংড়ি",
    "shrimp": "চিংড়ি", "chingri": "চিংড়ি", "sausage": "সসেজ",
    # vegetables
    "onion": "পেঁয়াজ", "peyaj": "পেঁয়াজ", "piyaj": "পেঁয়াজ", "garlic": "রসুন", "roshun": "রসুন",
    "rosun": "রসুন", "ginger": "আদা", "ada": "আদা", "potato": "আলু", "alu": "আলু", "aloo": "আলু",
    "tomato": "টমেটো", "green chili": "কাঁচা মরিচ", "green chilli": "কাঁচা মরিচ", "kacha morich": "কাঁচা মরিচ",
    "chili": "মরিচ", "chilli": "মরিচ", "morich": "মরিচ", "dry chili": "শুকনা মরিচ", "coriander": "ধনিয়া পাতা",
    "coriander leaves": "ধনিয়া পাতা", "dhonia pata": "ধনিয়া পাতা", "lemon": "লেবু", "lebu": "লেবু",
    "cucumber": "শসা", "shosha": "শসা", "carrot": "গাজর", "gajor": "গাজর", "cabbage": "বাঁধাকপি",
    "cauliflower": "ফুলকপি", "capsicum": "ক্যাপসিকাম", "mushroom": "মাশরুম", "lettuce": "লেটুস পাতা",
    "mint": "পুদিনা পাতা", "pudina": "পুদিনা পাতা", "spinach": "পালং শাক", "eggplant": "বেগুন",
    "begun": "বেগুন", "pumpkin": "মিষ্টি কুমড়া", "corn": "ভুট্টা", "olive": "জলপাই",
    # fruit
    "banana": "কলা", "kola": "কলা", "apple": "আপেল", "orange": "কমলা", "malta": "মাল্টা",
    "pineapple": "আনারস", "mango": "আম", "watermelon": "তরমুজ", "strawberry": "স্ট্রবেরি",
    "papaya": "পেঁপে", "grapes": "আঙ্গুর", "pomegranate": "ডালিম",
    # grocery (mudi)
    "rice": "চাল", "chal": "চাল", "basmati rice": "বাসমতি চাল", "lentils": "ডাল", "lentil": "ডাল", "dal": "ডাল",
    "oil": "তেল", "tel": "তেল", "soybean oil": "সয়াবিন তেল", "mustard oil": "সরিষার তেল",
    "olive oil": "অলিভ অয়েল", "sugar": "চিনি", "chini": "চিনি", "brown sugar": "ব্রাউন সুগার",
    "salt": "লবণ", "lobon": "লবণ", "flour": "আটা", "atta": "আটা", "maida": "ময়দা", "semolina": "সুজি",
    "suji": "সুজি", "turmeric": "হলুদ", "holud": "হলুদ", "cumin": "জিরা", "jira": "জিরা",
    "black pepper": "গোলমরিচ", "pepper": "গোলমরিচ", "cinnamon": "দারুচিনি", "cardamom": "এলাচ",
    "elach": "এলাচ", "clove": "লবঙ্গ", "bay leaf": "তেজপাতা", "chili powder": "মরিচের গুঁড়া",
    "coriander powder": "ধনিয়ার গুঁড়া", "garam masala": "গরম মসলা", "spices": "মসলা", "honey": "মধু",
    "vinegar": "সিরকা", "soy sauce": "সয়া সস", "tomato sauce": "টমেটো সস", "ketchup": "টমেটো সস",
    "mayonnaise": "মেয়োনিজ", "mayo": "মেয়োনিজ", "noodles": "নুডলস", "pasta": "পাস্তা",
    "bread": "পাউরুটি", "bun": "বান", "tea": "চা", "coffee": "কফি", "coffee beans": "কফি বিন",
    "water": "পানি", "mineral water": "মিনারেল পানি", "ice": "বরফ", "tissue": "টিস্যু",
    "chocolate": "চকলেট", "cocoa": "কোকো পাউডার", "vanilla": "ভ্যানিলা", "baking powder": "বেকিং পাউডার",
    "yeast": "ইস্ট", "corn flour": "কর্ন ফ্লাওয়ার",
    # dairy
    "milk": "দুধ", "dudh": "দুধ", "butter": "বাটার", "cheese": "চিজ", "cream cheese": "ক্রিম চিজ",
    "mozzarella": "মোজারেলা চিজ", "cream": "ক্রিম", "whipping cream": "হুইপিং ক্রিম",
    "yogurt": "দই", "doi": "দই", "ghee": "ঘি", "condensed milk": "কনডেন্সড মিল্ক",
}

_LATIN = re.compile(r"[A-Za-z]")


def has_bangla(text: str) -> bool:
    return bool(re.search(r"[\u0980-\u09FF]", text or ""))


def has_latin(text: str) -> bool:
    return bool(_LATIN.search(text or ""))


def bn_digits(text) -> str:
    return str(text).translate(_TO_BN_DIGITS)


def qty_bn(qty: Optional[float], unit: str) -> str:
    parts = []
    if qty is not None:
        parts.append(bn_digits(int(qty) if float(qty).is_integer() else f"{qty:g}"))
    if unit:
        parts.append(UNIT_BN.get(unit, unit))
    return " ".join(parts)


def date_bn(dt) -> str:
    return f"{bn_digits(dt.day)} {MONTH_BN[dt.month - 1]} {bn_digits(dt.year)}"


def dict_bn(name: str) -> Optional[str]:
    """Built-in dictionary, whole name only: "chicken" -> মুরগি, but "chicken breast boneless"
    is not in the list, so it goes to Gemini (or the owner) instead of losing "boneless"."""
    key = re.sub(r"[^a-z ]+", " ", (name or "").lower())
    key = re.sub(r"\s+", " ", key).strip()
    return ITEM_BN.get(key) if key else None


_TRANSLATE_SYSTEM = (
    "Translate each text into natural Bangla (Bengali script) as a Bangladeshi market shopkeeper would say it. "
    "These are café grocery item names or short delivery notes. Translate the whole text: keep every word and detail "
    "(brand, size, cut, type), never shorten or summarise. Write brand names in Bangla letters, "
    "use common Bangladeshi words (e.g. Onion = পেঁয়াজ, Chicken = মুরগি, Butter = বাটার), "
    "and write numbers with Bangla digits. Return one translation per input, same order."
)

_TRANSLATE_SCHEMA = {
    "type": "object",
    "properties": {"bangla": {"type": "array", "items": {"type": "string"}}},
    "required": ["bangla"],
}


def translate_bn(texts: Iterable[str], timeout_ms: Optional[int] = None) -> Dict[str, str]:
    """Gemini translation for anything the dictionary doesn't know. Returns {} if unavailable."""
    texts = [t for t in dict.fromkeys(t.strip() for t in texts if t and t.strip())]
    if not texts or not os.getenv("GEMINI_API_KEY"):
        return {}
    try:
        from google import genai
        from google.genai import types
        client = genai.Client(api_key=os.getenv("GEMINI_API_KEY"), http_options=types.HttpOptions(timeout=timeout_ms or int(os.getenv("GEMINI_TRANSLATE_TIMEOUT_MS", "20000"))))
        from app.services.bazaar_parser import gemini_generate
        resp = gemini_generate(
            client,
            contents=json.dumps(texts, ensure_ascii=False),
            config=types.GenerateContentConfig(
                system_instruction=_TRANSLATE_SYSTEM,
                response_mime_type="application/json",
                response_json_schema=_TRANSLATE_SCHEMA,
                temperature=0,
            ),
        )
        out = json.loads(resp.text or "{}").get("bangla", [])
    except Exception as e:  # quota, network, bad key: caller asks the owner to type it
        log.warning("Bangla translation (Gemini) failed: %s", e)
        return {}
    if len(out) != len(texts):
        log.warning("Bangla translation returned %s items for %s", len(out), len(texts))
        return {}
    return {src: bn.strip() for src, bn in zip(texts, out) if has_bangla(bn)}
