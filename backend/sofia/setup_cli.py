"""Comandi per la procedura guidata (eseguiti da Electron o dall'installer da sorgenti).

    python -m sofia profile       -> stampa le scelte attuali (JSON)
    python -m sofia verify-key    <- chiave su stdin             -> {"ok": true|false|null, "message": ...}
    python -m sofia verify-ha     <- {"url", "token"} su stdin  -> {"ok": true|false, "message": ...}
    python -m sofia list-models   <- {"provider", "key", "url"}  -> {"ok", "message", "models": [...], "url"}
    python -m sofia test-model    <- {"provider", "model", "key", "url"} -> {"ok": true|false|null, "message"}
    python -m sofia setup         <- JSON su stdin               -> eventi JSON, uno per riga

JSON di `setup`: {"name": "Sofia", "avatar": "female|male|custom", "model": "/percorso.vrm",
"voice": "female|male", "key": "sk-ant-...",
"home_assistant": {"enabled": true, "url": "http://...:8123", "token": "..."},
"brain": {"provider": "claude|openai|local", "model": "...", "url": "http://localhost:11434/v1", "key": "sk-..."}};
senza "key" la chiave salvata resta com'è (lo stesso per "token" di Home Assistant e per "key" di OpenAI
in "brain"; senza "home_assistant" o "brain" non cambia nulla).
Chiavi e token arrivano sempre da stdin, mai dalla riga di comando.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from . import profile
from .paths import MODELS_DIR


def emit(event: str, **data) -> None:
    print(json.dumps({"event": event, **data}, ensure_ascii=False), flush=True)


def log(text: str) -> None:
    emit("log", text=text)


def download_whisper() -> None:
    from faster_whisper.utils import download_model

    from .config import load_config

    cfg = load_config()
    sizes = {cfg["stt"]["model"]}
    if cfg["wake_word"].get("engine", "whisper") == "whisper":
        sizes.add(cfg["wake_word"]["whisper_model"])
    for size in sorted(sizes):
        log(f"modello Whisper '{size}'")
        download_model(size, cache_dir=str(MODELS_DIR / "whisper"))


def cmd_setup() -> int:
    req = json.loads(sys.stdin.read() or "{}")
    name = " ".join(str(req.get("name", "Sofia")).split())
    avatar = req.get("avatar", "female")
    voice = avatar if avatar in profile.AVATARS else req.get("voice", "female")
    if not profile.valid_name(name):
        emit("error", message="Nome non valido: da 1 a 20 lettere, spazi, apostrofi o trattini.")
        return 1
    if avatar not in (*profile.AVATARS, "custom") or voice not in profile.VOICES:
        emit("error", message="Scelta di avatar o voce non valida.")
        return 1
    key = req.get("key")
    ha = req.get("home_assistant")
    if ha is not None and not isinstance(ha, dict):
        emit("error", message="Impostazioni di Home Assistant non valide.")
        return 1
    brain = req.get("brain")
    if brain is not None:
        if not isinstance(brain, dict) or brain.get("provider") not in profile.PROVIDERS:
            emit("error", message="Scelta del cervello non valida.")
            return 1
        if brain["provider"] != "claude" and not str(brain.get("model") or "").strip():
            emit("error", message="Scegli il modello da usare.")
            return 1
    cals = req.get("calendars")
    if cals is not None:
        from . import calendars

        if not isinstance(cals, list) or not all(isinstance(c, dict) for c in cals):
            emit("error", message="Calendari non validi.")
            return 1
        for c in cals:
            if not calendars.valid_url(str(c.get("url", ""))):
                emit("error", message=f"Indirizzo del calendario «{c.get('name', '')}» non valido (serve un indirizzo https:// o l'ID di un calendario Google).")
                return 1
    if ha and ha.get("enabled"):
        from .homeassistant import normalize_url, valid_url

        if not valid_url(normalize_url(str(ha.get("url", "")))):
            emit("error", message="Indirizzo di Home Assistant non valido (es. http://homeassistant.local:8123).")
            return 1

    steps = [
        ("Scarico la voce", lambda: profile.download_voices(voice, log)),
        ("Scarico il riconoscimento vocale (Whisper)", download_whisper),
        ("Preparo l'avatar", lambda: profile.install_model(
            Path(req.get("model", "")) if avatar == "custom" else profile.fetch_stock_avatar(avatar, log), log)),
        ("Salvo le impostazioni", lambda: notes.extend(profile.apply_profile(name, voice))),
    ]
    if key is not None:
        steps.append(("Salvo la chiave", lambda: profile.write_key(str(key).strip())))
    if brain is not None:
        bkey = brain.get("key")
        steps.append(("Imposto il cervello", lambda: profile.apply_brain(
            brain["provider"], str(brain.get("model") or "").strip(), str(brain.get("url") or ""),
            None if bkey is None else str(bkey))))
    if cals is not None:
        steps.append(("Salvo i calendari", lambda: calendars.save_sources(cals)))
    net = req.get("network")
    if isinstance(net, dict):
        code = net.get("code")
        if net.get("enabled") and not str(code or "").strip():
            from .network import new_code

            code = new_code()
        steps.append(("Configuro la rete di sofIA", lambda: profile.apply_network(
            bool(net.get("enabled")), str(net.get("name") or ""), None if code is None else str(code))))
    if ha is not None:
        token = ha.get("token")
        steps.append(("Configuro Home Assistant", lambda: profile.apply_home_assistant(
            bool(ha.get("enabled")), str(ha.get("url", "")), None if token is None else str(token))))
    notes: list[str] = []
    title = ""
    try:
        for i, (title, fn) in enumerate(steps):
            emit("step", index=i, total=len(steps) + 1, title=title)
            fn()
        emit("step", index=len(steps), total=len(steps) + 1, title="Verifico il cervello")
        status = profile.verify_brain()
        log(status[1])
        ha_status = None
        if ha and ha.get("enabled"):
            text = profile.config_text()
            ok, msg = profile.verify_home_assistant(
                profile.get_scalar(text, "home_assistant", "url") or "",
                profile.read_env(profile.ha_token_env(text)))
            ha_status = {"ok": ok, "message": msg}
            log(f"Home Assistant: {msg}")
    except Exception as e:  # noqa: BLE001
        emit("error", message=f"{title}: {e}")
        return 1
    emit("done", notes=notes, key={"ok": status[0], "message": status[1]}, home_assistant=ha_status)
    return 0


def cmd_verify_key() -> int:
    key = sys.stdin.read().strip() or profile.read_key()
    if not key:
        print(json.dumps({"ok": False, "message": "Inserisci prima la chiave."}, ensure_ascii=False))
        return 0
    ok, msg = profile.verify_key(key)
    print(json.dumps({"ok": ok, "message": msg}, ensure_ascii=False))
    return 0


def cmd_verify_ha() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        req = {}
    token = str(req.get("token") or "").strip() or profile.read_env(profile.ha_token_env())
    ok, msg = profile.verify_home_assistant(str(req.get("url") or ""), token)
    print(json.dumps({"ok": ok, "message": msg}, ensure_ascii=False))
    return 0


def cmd_verify_calendar() -> int:
    """Prova l'accesso ai calendari Google configurati (o all'ID scritto sullo standard input)."""
    import datetime as dt

    from .calendars import Calendars
    from .gcalendar import GoogleCalendar, is_calendar_id

    given = "" if sys.stdin.isatty() else sys.stdin.read().strip()
    if given and not is_calendar_id(given):
        print(json.dumps({"ok": False, "message": "ID del calendario non valido."}, ensure_ascii=False))
        return 1
    sources = [{"name": "Famiglia", "url": given}] if given else Calendars.google_sources()
    google, now, results = GoogleCalendar(), dt.datetime.now(), []
    for s in sources:
        try:
            items, role = google.list(s["url"], now, now + dt.timedelta(days=30))
            results.append({"name": s["name"], "ok": True, "events": len(items), "can_write": role in ("writer", "owner")})
        except Exception as e:  # noqa: BLE001
            results.append({"name": s["name"], "ok": False, "message": str(e)})
    ok = bool(results) and all(r["ok"] for r in results)
    print(json.dumps({"ok": ok, "calendars": results}, ensure_ascii=False))
    return 0 if ok else 1


def _read_json() -> dict:
    try:
        req = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        req = {}
    return req if isinstance(req, dict) else {}


def cmd_list_models() -> int:
    req = _read_json()
    r = profile.list_models(str(req.get("provider") or ""), str(req.get("key") or "").strip(), str(req.get("url") or ""))
    print(json.dumps(r, ensure_ascii=False))
    return 0


def cmd_test_model() -> int:
    req = _read_json()
    provider = str(req.get("provider") or "")
    if provider not in ("openai", "local"):
        ok, msg = False, "Cervello non valido."
    else:
        ok, msg = profile.test_model(provider, str(req.get("model") or ""), str(req.get("key") or "").strip(),
                                     str(req.get("url") or ""))
    print(json.dumps({"ok": ok, "message": msg}, ensure_ascii=False))
    return 0


def cmd_selftest() -> int:
    """Controlla il pacchetto: librerie native, dati inclusi e, se ci sono le voci, una sintesi vera."""
    import importlib
    import tempfile

    results, ok = {}, True
    for mod in ("numpy", "sounddevice", "ctranslate2", "faster_whisper", "onnxruntime", "kokoro_onnx",
                "piper", "anthropic", "openai", "websockets", "yaml", "psutil", "pptx", "docx", "markdown",
                "icalendar", "recurring_ical_events", "sofia.mood", "sofia.family", "sofia.voiceid",
                "sofia.spotify", "sofia.player", "cryptography.hazmat.primitives.asymmetric.padding", "sofia.gcalendar"):
        try:
            importlib.import_module(mod)
            results[mod] = "ok"
        except Exception as e:  # noqa: BLE001
            results[mod], ok = f"ERRORE: {e}", False
    try:  # i modelli di documento devono essere inclusi nel pacchetto
        import docx
        import pptx

        with tempfile.TemporaryDirectory() as d:
            pptx.Presentation().save(f"{d}/t.pptx")
            docx.Document().save(f"{d}/t.docx")
        results["documenti"] = "ok"
    except Exception as e:  # noqa: BLE001
        results["documenti"], ok = f"ERRORE: {e}", False
    try:
        import faster_whisper.vad as vad

        vad.get_vad_model()
        results["vad"] = "ok"
    except Exception as e:  # noqa: BLE001
        results["vad"], ok = f"ERRORE: {e}", False
    try:  # impronta della voce: il calcolo dei coefficienti deve funzionare anche nel pacchetto
        import numpy as np

        from .voiceid import fbank

        results["impronta voce"] = "ok" if fbank(np.zeros(16000, np.int16)).shape == (98, 80) else "ERRORE: fbank"
        ok = ok and results["impronta voce"] == "ok"
    except Exception as e:  # noqa: BLE001
        results["impronta voce"], ok = f"ERRORE: {e}", False
    from .config import load_config
    from .tts import KokoroSpeaker, PiperSpeaker

    tts = load_config()["tts"]
    for label, cls in (("voce kokoro", KokoroSpeaker), ("voce piper", PiperSpeaker)):
        try:
            _wav, secs = cls(tts).synthesize_wav("Ciao, sono pronta.")
            results[label] = f"ok ({secs:.1f} s di audio)"
        except RuntimeError as e:  # modello non scaricato: normale in CI
            results[label] = f"saltato: {e}"
        except Exception as e:  # noqa: BLE001
            results[label], ok = f"ERRORE: {e}", False
    print(json.dumps({"ok": ok, "results": results}, ensure_ascii=False, indent=1))
    return 0 if ok else 1


def run(argv: list[str]) -> int:
    cmd = argv[0]
    if cmd == "selftest":
        return cmd_selftest()
    if cmd == "profile":
        print(json.dumps(profile.read_profile(), ensure_ascii=False))
        return 0
    if cmd == "verify-key":
        return cmd_verify_key()
    if cmd == "verify-ha":
        return cmd_verify_ha()
    if cmd == "verify-calendar":
        return cmd_verify_calendar()
    if cmd == "setup":
        return cmd_setup()
    if cmd == "list-models":
        return cmd_list_models()
    if cmd == "test-model":
        return cmd_test_model()
    print(f"comando sconosciuto: {cmd}", file=sys.stderr)
    return 2
