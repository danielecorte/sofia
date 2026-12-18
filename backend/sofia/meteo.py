"""Meteo di casa da Open-Meteo (gratuito, senza chiave): lo stesso servizio dell'orologio-meteo del chiosco."""
from __future__ import annotations

import datetime as dt
import json
import urllib.parse
import urllib.request

URL = "https://api.open-meteo.com/v1/forecast"


def _deg(v) -> str:
    return f"{round(v) + 0}°C"  # + 0: niente «-0°C»

_CODES = {
    0: "sereno", 1: "poco nuvoloso", 2: "parzialmente nuvoloso", 3: "coperto", 45: "nebbia", 48: "nebbia con brina",
    51: "pioviggine debole", 53: "pioviggine", 55: "pioviggine intensa", 56: "pioviggine gelata", 57: "pioviggine gelata",
    61: "pioggia debole", 63: "pioggia", 65: "pioggia forte", 66: "pioggia gelata", 67: "pioggia gelata forte",
    71: "neve debole", 73: "neve", 75: "neve forte", 77: "nevischio", 80: "rovesci deboli", 81: "rovesci",
    82: "rovesci forti", 85: "rovesci di neve", 86: "rovesci di neve forti", 95: "temporale",
    96: "temporale con grandine", 99: "temporale con grandine forte",
}
_DAYS = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"]


def describe(code: int) -> str:
    return _CODES.get(int(code), "tempo variabile")


def forecast(place: str, lat: float, lon: float, days: int = 3) -> str:
    days = max(1, min(int(days), 7))
    q = urllib.parse.urlencode({
        "latitude": lat, "longitude": lon, "timezone": "Europe/Rome", "forecast_days": days,
        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m",
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum",
    })
    with urllib.request.urlopen(f"{URL}?{q}", timeout=10) as r:
        j = json.load(r)
    c = j["current"]
    lines = [
        f"Meteo a {place} adesso: {describe(c['weather_code'])}, {_deg(c['temperature_2m'])} "
        f"(percepiti {_deg(c['apparent_temperature'])}), umidità {c['relative_humidity_2m']}%, "
        f"vento {c['wind_speed_10m']:.0f} km/h."
    ]
    d = j["daily"]
    for i, day in enumerate(d["time"]):
        name = ["oggi", "domani"][i] if i < 2 else _DAYS[dt.date.fromisoformat(day).weekday()]
        rain = d["precipitation_probability_max"][i]
        lines.append(
            f"{name.capitalize()}: {describe(d['weather_code'][i])}, min {_deg(d['temperature_2m_min'][i])}, "
            f"max {_deg(d['temperature_2m_max'][i])}"
            + (f", pioggia/neve {rain}% ({d['precipitation_sum'][i]:.1f} mm)" if rain is not None and rain >= 20 else "")
            + "."
        )
    return "\n".join(lines)
