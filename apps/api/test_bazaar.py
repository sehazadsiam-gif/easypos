import os
import uuid
from urllib.parse import unquote

os.environ.pop("GEMINI_API_KEY", None)  # tests use the offline rule parser unless they fake Gemini

from fastapi.testclient import TestClient
from app.main import app
import json
from app.services import bazaar_parser
from app.services.bazaar_parser import rule_parse, parse_requisition, item_key_from_text
from app.routers.bazaar import wa_number

client = TestClient(app)


def _h(emp_id="1001", pw="258000"):
    r = client.post("/auth/login", json={"tenant": "crown", "emp_id": emp_id, "password": pw})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}


def test_rule_parser_handles_whatsapp_style_lists():
    text = "chicken 12kg, peyaj 5 kg\n- dim ২ tray\nalu 10 কেজি\nGreen chili"
    lines = rule_parse(text, [], {})
    got = [(l["name"].lower(), l["qty"], l["unit"]) for l in lines]
    assert got == [("chicken", 12, "kg"), ("peyaj", 5, "kg"), ("dim", 2, "tray"),
                   ("alu", 10, "kg"), ("green chili", None, "")]
    assert item_key_from_text("peyaj 5kg") == "peyaj"
    got = [(l["name"], l["qty"], l["unit"]) for l in rule_parse("7up 24 can\nlemon x6\n1.5 kg butter\n2. Vitamin B12 2 box", [], {})]
    assert got == [("7up", 24, "can"), ("Lemon", 6, ""), ("Butter", 1.5, "kg"), ("Vitamin B12", 2, "box")]


def test_shop_hints_and_learned_routes():
    shops = [{"id": 1, "name": "Chicken shop", "sells": "chicken, dim, egg"},
             {"id": 2, "name": "Vegetables", "sells": "peyaj, alu, tomato"}]
    lines, parser = parse_requisition("chicken 3kg\npeyaj 2kg\nbutter 1 kg", shops, {})
    assert parser == "rules"
    assert [l["shop_id"] for l in lines] == [1, 2, None]
    assert lines[2]["flagged"] and "No shop" in lines[2]["flag_reason"]
    routes = {"butter": {"display_name": "Butter", "shop_id": 2, "unit": "kg"}}
    lines, _ = parse_requisition("butter 1 kg", shops, routes)
    assert lines[0]["shop_id"] == 2 and not lines[0]["flagged"]


def test_wa_number_bangladesh():
    assert wa_number("01712-345678") == "8801712345678"
    assert wa_number("+880 1712 345678") == "8801712345678"


def test_full_bazaar_flow_chef_to_whatsapp():
    owner = _h()
    # letters only, from a set that can't spell a real item (so the Bangla dictionary never matches)
    tag = "".join("qwxzvj"[int(c, 16) % 6] for c in uuid.uuid4().hex[:8])
    # long random part so it never looks "close" to an unknown item learned in an earlier run
    unk = "zz" + "".join("qwxzvj"[int(c, 16) % 6] for c in uuid.uuid4().hex[:24])
    meat = client.post("/bazaar/shops", headers=owner, json={"name": f"Chicken {tag}", "phone": "01711111111", "sells": f"chick{tag}, murgi"}).json()
    veg = client.post("/bazaar/shops", headers=owner, json={"name": f"Veg {tag}", "phone": "01722222222", "sells": f"onion{tag}, alu"}).json()

    emp = "C" + tag
    r = client.post("/bazaar/chefs", headers=owner, json={"name": "Chef Rahim", "emp_id": emp, "password": "pw" + tag})
    assert r.status_code == 200, r.text
    assert client.post("/bazaar/chefs", headers=owner, json={"name": "Dup", "emp_id": "X" + tag, "password": "258000"}).status_code == 400
    chef = _h(emp, "pw" + tag)

    cu = str(uuid.uuid4())
    r = client.post("/bazaar/requisitions", headers=chef, json={"raw_text": f"chick{tag} 12kg\nonion{tag} 5 kg\n{unk} 2 pcs", "needed_by": "Today 10 AM", "client_uuid": cu})
    assert r.status_code == 200, r.text
    req = r.json()
    assert req["status"] == "pending" and len(req["lines"]) == 3
    assert req["lines"][0]["shop_id"] == meat["id"] and req["lines"][1]["shop_id"] == veg["id"]
    assert req["lines"][2]["shop_id"] is None and req["lines"][2]["flagged"]
    # resubmitting the same list (offline retry) does not duplicate it
    assert client.post("/bazaar/requisitions", headers=chef, json={"raw_text": "x 1kg", "client_uuid": cu}).json()["id"] == req["id"]

    # chef cannot approve or see shop messages
    assert client.post(f"/bazaar/requisitions/{req['id']}/approve", headers=chef).status_code == 403
    # approval blocked until every line has a shop
    assert client.post(f"/bazaar/requisitions/{req['id']}/approve", headers=owner).status_code == 400

    # Bangla name is optional: a missing one never flags a line or blocks approval
    assert not any("Bangla" in (l["flag_reason"] or "") for l in req["lines"])
    lines = [{"name": l["name"], "qty": l["qty"], "unit": l["unit"], "shop_id": l["shop_id"] or veg["id"]} for l in req["lines"]]
    lines[0]["qty"] = 15
    r = client.put(f"/bazaar/requisitions/{req['id']}/lines", headers=owner, json={"lines": lines})
    assert r.status_code == 200 and r.json()["lines"][0]["qty"] == 15
    for l, bn in zip(lines, ["মুরগি", "পেঁয়াজ", ""]):
        l["name_bn"] = bn
    client.put(f"/bazaar/requisitions/{req['id']}/lines", headers=owner, json={"lines": lines, "needed_by": "আজ সকাল ১০টা"})
    assert client.post(f"/bazaar/requisitions/{req['id']}/approve", headers=owner).json()["status"] == "approved"

    client.put("/bazaar/settings", headers=owner, json={"manager_phone": "01733333333", "business_name_bn": "ক্রাউন কফি"})
    res = client.get(f"/bazaar/requisitions/{req['id']}/messages", headers=owner).json()
    by_shop = {m["shop_id"]: m for m in res["shops"]}
    assert set(by_shop) == {meat["id"], veg["id"]}
    meat_text = by_shop[meat["id"]]["text"]
    assert "*ক্রাউন কফি – বাজার #" in meat_text and "১. মুরগি – ১৫ কেজি" in meat_text
    assert "পেঁয়াজ" not in meat_text and "kg" not in meat_text
    assert by_shop[meat["id"]]["wa_url"].startswith("https://wa.me/8801711111111?text=")
    assert "কখন লাগবে: আজ সকাল ১০টা" in unquote(by_shop[veg["id"]]["wa_url"])
    copy = res["manager_copy"]
    assert copy["wa_url"].startswith("https://wa.me/8801733333333?text=") and "পেঁয়াজ" in copy["text"] and "মুরগি" in copy["text"]
    assert client.get("/bazaar/status", headers=chef).json()["manager_wa"] == "8801733333333"

    assert client.post(f"/bazaar/requisitions/{req['id']}/sent", headers=owner, json={"shop_id": meat["id"]}).status_code == 200
    assert client.get(f"/bazaar/requisitions/{req['id']}", headers=owner).json()["sent_shop_ids"] == [meat["id"]]

    # learned: the unknown item now routes to Veg automatically (it was approved without a Bangla name)
    r = client.post("/bazaar/requisitions", headers=chef, json={"raw_text": f"{unk} 4 pcs"}).json()
    assert r["lines"][0]["shop_id"] == veg["id"] and not r["lines"][0]["flagged"]
    assert r["lines"][0]["name_bn"] is None

    # chef sees only their own lists
    mine = client.get("/bazaar/requisitions", headers=chef).json()
    assert {x["id"] for x in mine} >= {req["id"], r["id"]}
    assert client.get("/bazaar/status", headers=owner).json()["pending"] >= 1


class _FakeGemini:
    """Stands in for google.genai.Client so tests need no key or network."""
    last_config = None

    def __init__(self, reply=None, error=None):
        self.reply, self.error = reply, error

    def __call__(self, **kwargs):
        outer = self

        class _Models:
            def generate_content(self, model, contents, config):
                _FakeGemini.last_config = config
                if outer.error:
                    raise outer.error
                return type("R", (), {"text": json.dumps(outer.reply)})()

        return type("C", (), {"models": _Models()})()


def test_gemini_reply_is_used_and_checked(monkeypatch):
    from google import genai
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    reply = {"lines": [
        {"name": "Chicken", "name_bn": "মুরগি", "qty": 12, "unit": "kg", "shop_id": 1, "unsure": False, "reason": "", "original_text": "murgi 12 kg"},
        {"name": "Onion", "name_bn": "Onion", "qty": 5, "unit": "KG", "shop_id": 99, "unsure": False, "reason": "", "original_text": "peyaj 5kg"},
        {"name": "Saffron", "name_bn": "জাফরান", "qty": None, "unit": "", "shop_id": None, "unsure": True, "reason": "Not sure which shop", "original_text": "jafran"},
    ]}
    monkeypatch.setattr(genai, "Client", _FakeGemini(reply=reply))
    shops = [{"id": 1, "name": "Chicken", "sells": "chicken"}, {"id": 2, "name": "Veg", "sells": "onion"}]
    lines, parser = parse_requisition("murgi 12 kg\npeyaj 5kg\njafran", shops, {})
    assert parser == "ai"
    # the name is the chef's own words, not the AI's English rename
    assert (lines[0]["name"], lines[0]["qty"], lines[0]["shop_id"], lines[0]["flagged"]) == ("Murgi", 12, 1, False)
    # unknown shop id from the AI is dropped, then the shop hint fills it in; unit is normalised
    assert (lines[1]["shop_id"], lines[1]["unit"]) == (2, "kg")
    assert lines[2]["flagged"] and "No quantity" in lines[2]["flag_reason"]
    assert _FakeGemini.last_config.response_mime_type == "application/json"
    # Bangla from the AI is kept; a non-Bangla answer is replaced from the dictionary
    assert [l["name_bn"] for l in lines] == ["মুরগি", "পেঁয়াজ", "জাফরান"]


def test_gemini_failure_falls_back_to_basic_sorting(monkeypatch):
    from google import genai
    from google.genai import errors
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(genai, "Client", _FakeGemini(error=errors.APIError(429, {"error": {"message": "quota"}})))
    lines, parser = parse_requisition("alu 10 kg", [{"id": 2, "name": "Veg", "sells": "alu"}], {})
    assert parser == "rules" and lines[0]["shop_id"] == 2


def test_bangla_dictionary_and_formatting():
    from datetime import datetime
    from app.services.bangla import dict_bn, qty_bn, date_bn
    lines, _ = parse_requisition("murgi 12 kg\npeyaj 5kg\nGreen chili 1 kg\n1.5 ltr milk", [], {})
    assert [l["name_bn"] for l in lines] == ["মুরগি", "পেঁয়াজ", "কাঁচা মরিচ", "দুধ"]
    # whole-name matches only: "Fresh tomato" must not lose "fresh"
    assert dict_bn("Tomato") == "টমেটো" and dict_bn("Fresh tomato") is None and dict_bn("zzz") is None
    assert qty_bn(12, "kg") == "১২ কেজি" and qty_bn(1.5, "ltr") == "১.৫ লিটার" and qty_bn(3, "tray") == "৩ ট্রে"
    assert date_bn(datetime(2026, 12, 5)) == "৫ ডিসেম্বর ২০২৬"


def test_passcode_999999_chef_only_and_owner_only_approval():
    # Password-only login with 999999 logs directly into Chef / Barista (role=chef)
    r_chef = client.post("/auth/login", json={"tenant": "crown", "password": "999999"})
    assert r_chef.status_code == 200, r_chef.text
    chef_data = r_chef.json()
    assert chef_data["role"] == "chef"
    chef_h = {"Authorization": "Bearer " + chef_data["token"]}

    # Chef can submit a bazaar list
    r_sub = client.post("/bazaar/requisitions", headers=chef_h, json={"raw_text": "milk 5 ltr"})
    assert r_sub.status_code == 200, r_sub.text
    rid = r_sub.json()["id"]

    # Neither chef (999999) nor manager (456456) can approve or fetch shop WhatsApp links
    assert client.post(f"/bazaar/requisitions/{rid}/approve", headers=chef_h).status_code == 403
    assert client.get(f"/bazaar/requisitions/{rid}/messages", headers=chef_h).status_code == 403

    r_mgr = client.post("/auth/login", json={"tenant": "crown", "password": "456456"})
    assert r_mgr.status_code == 200
    mgr_h = {"Authorization": "Bearer " + r_mgr.json()["token"]}
    assert client.post(f"/bazaar/requisitions/{rid}/approve", headers=mgr_h).status_code == 403


def test_ai_cannot_shorten_or_reword_what_was_typed(monkeypatch):
    from google import genai
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    reply = {"lines": [
        {"name": "Chicken breast", "name_bn": "হাড় ছাড়া মুরগির বুকের মাংস", "qty": 5, "unit": "kg", "shop_id": 1,
         "unsure": False, "reason": "", "original_text": "Chicken breast boneless 5kg"},
        {"name": "Cheese", "name_bn": "মোজারেলা চিজ", "qty": 2, "unit": "kg", "shop_id": 1,
         "unsure": False, "reason": "", "original_text": "Mozzarella cheese (Amul) 2 kg"},
    ]}
    monkeypatch.setattr(genai, "Client", _FakeGemini(reply=reply))
    shops = [{"id": 1, "name": "Meat", "sells": ""}]
    lines, _ = parse_requisition("Chicken breast boneless 5kg\nMozzarella cheese (Amul) 2 kg", shops, {})
    assert [l["name"] for l in lines] == ["Chicken breast boneless", "Mozzarella cheese (Amul)"]
    assert lines[0]["name_bn"] == "হাড় ছাড়া মুরগির বুকের মাংস"


def test_similar_learned_item_gives_shop_but_not_name():
    routes = {"chicken breast": {"display_name": "Chicken breast", "shop_id": 7, "unit": "kg", "name_bn": "মুরগির বুকের মাংস"}}
    lines, _ = parse_requisition("chicken breasts 3 kg", [{"id": 7, "name": "Meat", "sells": ""}], routes)
    assert lines[0]["name"] == "Chicken breasts" and lines[0]["shop_id"] == 7
    assert lines[0]["name_bn"] is None  # not the same item, so its Bangla isn't reused
    lines, _ = parse_requisition("chicken breast 3 kg", [{"id": 7, "name": "Meat", "sells": ""}], routes)
    assert lines[0]["name_bn"] == "মুরগির বুকের মাংস"


def test_submit_saves_instantly_and_ai_sorts_in_background(monkeypatch):
    # The chef must not wait on Gemini (that hit the 60 s gateway limit = 504).
    from google import genai
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    owner = _h()
    shop = client.post("/bazaar/shops", headers=owner, json={"name": "Dairy qwxz", "phone": "01744444444", "sells": ""}).json()
    reply = {"lines": [{"name": "Milk", "name_bn": "দুধ", "qty": 5, "unit": "ltr", "shop_id": shop["id"],
                        "unsure": False, "reason": "", "original_text": "milk 5 ltr"}]}
    monkeypatch.setattr(genai, "Client", _FakeGemini(reply=reply))
    r = client.post("/bazaar/requisitions", headers=owner, json={"raw_text": "milk 5 ltr"})
    assert r.status_code == 200 and r.json()["parser"] == "sorting"   # saved before the AI ran
    after = client.get(f"/bazaar/requisitions/{r.json()['id']}", headers=owner).json()
    assert after["parser"] == "ai" and after["lines"][0]["shop_id"] == shop["id"]
    client.put(f"/bazaar/shops/{shop['id']}", headers=owner, json={"name": "Dairy qwxz", "phone": "01744444444", "sells": "", "active": False})


def test_background_ai_failure_leaves_basic_sorting(monkeypatch):
    from google import genai
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(genai, "Client", _FakeGemini(error=RuntimeError("timeout")))
    r = client.post("/bazaar/requisitions", headers=_h(), json={"raw_text": "zzqwxz 2 pcs"})
    assert r.status_code == 200
    after = client.get(f"/bazaar/requisitions/{r.json()['id']}", headers=_h()).json()
    assert after["parser"] == "rules" and after["lines"][0]["name"].lower().startswith("zzqwxz")


def test_busy_main_model_falls_back_to_backup_model(monkeypatch):
    # Google answered "503 high demand" for the main model; the backup model must be tried.
    from google import genai
    from google.genai import errors
    from app.services import bazaar_parser
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    used = []
    reply = {"lines": [{"name": "tomato", "name_bn": "টমেটো", "qty": 2, "unit": "kg", "shop_id": 1,
                        "unsure": False, "reason": "", "original_text": "tomato 2 kg"}]}

    class _Models:
        def generate_content(self, model, contents, config):
            used.append(model)
            if model == bazaar_parser.AI_MODEL:
                raise errors.APIError(503, {"error": {"code": 503, "message": "high demand", "status": "UNAVAILABLE"}})
            return type("R", (), {"text": json.dumps(reply)})()

    monkeypatch.setattr(genai, "Client", lambda **kw: type("C", (), {"models": _Models()})())
    lines, parser = parse_requisition("tomato 2 kg", [{"id": 1, "name": "Veg", "sells": "vegetables"}], {})
    assert parser == "ai" and lines[0]["shop_id"] == 1
    assert used == [bazaar_parser.AI_MODEL, bazaar_parser.FALLBACK_MODELS[0]]


def test_bangla_spelling_fixed_without_ai_and_english_kept():
    lines, _ = parse_requisition("পিয়াজ ৫ কেজি\nরসুম ১ কেজি\nchicken breast boneless skinless 3 kg", [], {}, use_ai=False)
    assert [l["name_bn"] for l in lines[:2]] == ["পেঁয়াজ", "রসুন"]
    assert lines[0]["name"] == "Onion" and 'chef wrote "পিয়াজ"' in lines[0]["flag_reason"]
    assert lines[2]["name"] == "Chicken breast boneless skinless"


def test_ai_fixes_bangla_spelling_but_never_english(monkeypatch):
    from google import genai
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    reply = {"lines": [
        {"name": "Onion", "name_bn": "পেঁয়াজ", "qty": 5, "unit": "kg", "shop_id": None, "unsure": False, "reason": "", "original_text": "পিয়াজ ৫ কেজি"},
        {"name": "Mozzarella", "name_bn": "মোজারেলা চিজ (আমুল)", "qty": 1, "unit": "kg", "shop_id": None, "unsure": False, "reason": "", "original_text": "Mozzarella cheese (Amul) 1 kg"},
    ]}
    monkeypatch.setattr(genai, "Client", _FakeGemini(reply=reply))
    lines, parser = parse_requisition("পিয়াজ ৫ কেজি\nMozzarella cheese (Amul) 1 kg", [], {})
    assert parser == "ai"
    assert lines[0]["name"] == "Onion" and lines[0]["name_bn"] == "পেঁয়াজ" and "Spelling fixed" in lines[0]["flag_reason"]
    assert lines[1]["name"] == "Mozzarella cheese (Amul)"


def test_learning_stage_and_unusual_amount():
    owner = _h()
    tag = "".join("qwxzvj"[int(c, 16) % 6] for c in uuid.uuid4().hex[:20])
    shop = client.post("/bazaar/shops", headers=owner, json={"name": f"Sp {tag[:6]}", "phone": "01755555555", "sells": f"spice{tag}"}).json()
    st = client.get("/bazaar/status", headers=owner).json()["learning"]
    assert st["days"] == 30 and st["active"] and st["day"] >= 1
    # learning stage: a guessed shop is highlighted
    r = client.post("/bazaar/requisitions", headers=owner, json={"raw_text": f"spice{tag} 2 kg"}).json()
    assert r["lines"][0]["shop_id"] == shop["id"] and "learning" in r["lines"][0]["flag_reason"]
    # approve the same item 3 times at ~2 kg, then 20 kg is unusual
    for rid in [r["id"]] + [client.post("/bazaar/requisitions", headers=owner, json={"raw_text": f"spice{tag} 2 kg"}).json()["id"] for _ in range(2)]:
        assert client.post(f"/bazaar/requisitions/{rid}/approve", headers=owner).status_code == 200
    r = client.post("/bazaar/requisitions", headers=owner, json={"raw_text": f"spice{tag} 20 kg"}).json()
    assert "Unusual amount: usually about 2 kg" in r["lines"][0]["flag_reason"]
    assert "learning" not in r["lines"][0]["flag_reason"]  # learned now, not a guess
    client.post(f"/bazaar/requisitions/{r['id']}/reject", headers=owner, json={"reason": "test"})
    # learning can be switched off
    s = client.put("/bazaar/settings", headers=owner, json={"learning_days": 0}).json()
    assert s["learning"]["active"] is False
    client.put("/bazaar/settings", headers=owner, json={"learning_days": 30})
    client.put(f"/bazaar/shops/{shop['id']}", headers=owner, json={"name": f"Sp {tag[:6]}", "phone": "01755555555", "sells": "", "active": False})


def test_push_subscribe_and_key():
    owner = _h()
    k = client.get("/bazaar/push/key", headers=owner).json()["public_key"]
    assert len(k) > 80 and client.get("/bazaar/push/key", headers=owner).json()["public_key"] == k
    sub = {"endpoint": "https://push.example.invalid/" + uuid.uuid4().hex, "keys": {"p256dh": "x" * 20, "auth": "y" * 10}}
    assert client.post("/bazaar/push/subscribe", headers=owner, json=sub).status_code == 200
    assert client.post("/bazaar/push/unsubscribe", headers=owner, json=sub).status_code == 200


def test_owner_can_delete_a_list_chef_cannot():
    owner = _h()
    r = client.post("/bazaar/requisitions", headers=owner, json={"raw_text": "zzqwxzdel 1 pcs"}).json()
    chef_tok = client.post("/auth/login", json={"tenant": "crown", "password": "999999"}).json()["token"]
    assert client.delete(f"/bazaar/requisitions/{r['id']}", headers={"Authorization": "Bearer " + chef_tok}).status_code == 403
    assert client.delete(f"/bazaar/requisitions/{r['id']}", headers=owner).status_code == 200
    assert client.get(f"/bazaar/requisitions/{r['id']}", headers=owner).status_code == 404


def test_outbox_merges_kitchen_and_bar_lists_per_shop():
    owner = _h()
    tag = "".join("qwxzvj"[int(c, 16) % 6] for c in uuid.uuid4().hex[:20])
    mudi = client.post("/bazaar/shops", headers=owner, json={"name": f"Mudi {tag[:5]}", "phone": "01766666666", "sells": f"rice{tag}, sugar{tag}"}).json()
    veg = client.post("/bazaar/shops", headers=owner, json={"name": f"Veg {tag[:5]}", "phone": "01777777777", "sells": f"onion{tag}"}).json()
    # clear anything approved-but-unsent from other tests out of the way
    for s in client.get("/bazaar/outbox", headers=owner).json()["shops"]:
        client.post("/bazaar/outbox/sent", headers=owner, json={"shop_id": s["shop_id"], "requisition_ids": s["requisition_ids"]})
    a = client.post("/bazaar/requisitions", headers=owner, json={"raw_text": f"rice{tag} 5 kg\nonion{tag} 3 kg", "needed_by": "আজ সকালে"}).json()
    b = client.post("/bazaar/requisitions", headers=owner, json={"raw_text": f"rice{tag} 2 kg\nsugar{tag} 1 kg", "note": "বার"}).json()
    for r in (a, b):
        assert client.post(f"/bazaar/requisitions/{r['id']}/approve", headers=owner).status_code == 200
    box = {s["shop_id"]: s for s in client.get("/bazaar/outbox", headers=owner).json()["shops"]}
    m = box[mudi["id"]]
    assert m["requisition_ids"] == [a["id"], b["id"]] and m["item_count"] == 2
    rice = [i for i in m["items"] if i["name"].lower().startswith("rice")][0]
    assert rice["qty"] == 7  # 5 kg + 2 kg in one line
    assert "– ৭ কেজি" in m["text"] and "কখন লাগবে: আজ সকালে" in m["text"] and "নোট: বার" in m["text"]
    assert box[veg["id"]]["requisition_ids"] == [a["id"]]
    # one tap marks the shop sent on both lists; the shop leaves the outbox
    assert client.post("/bazaar/outbox/sent", headers=owner, json={"shop_id": mudi["id"], "requisition_ids": m["requisition_ids"]}).json()["marked"] == 2
    left = {s["shop_id"] for s in client.get("/bazaar/outbox", headers=owner).json()["shops"]}
    assert mudi["id"] not in left and veg["id"] in left
    assert mudi["id"] in client.get(f"/bazaar/requisitions/{b['id']}", headers=owner).json()["sent_shop_ids"]
    client.post("/bazaar/outbox/sent", headers=owner, json={"shop_id": veg["id"], "requisition_ids": [a["id"]]})
    for s in (mudi, veg):
        client.put(f"/bazaar/shops/{s['id']}", headers=owner, json={"name": s["name"], "phone": s["phone"], "sells": "", "active": False})


def test_shop_message_date_is_tomorrow_dhaka(monkeypatch):
    from datetime import datetime
    from app.routers import bazaar as bz
    # 20:30 UTC on 8 Dec is already 9 Dec 02:30 in Dhaka, so the shop sees 10 Dec
    monkeypatch.setattr(bz, "now", lambda: datetime(2026, 12, 8, 20, 30))
    assert bz._delivery_day() == "১০ ডিসেম্বর ২০২৬"
    monkeypatch.setattr(bz, "now", lambda: datetime(2026, 12, 31, 10, 0))
    assert bz._delivery_day() == "১ জানুয়ারি ২০২৭"
