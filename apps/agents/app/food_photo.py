"""Foto de comida (KAN-110).

El servicio PROPONE qué hay en la foto: alimentos del catálogo (por slug) o texto
libre, con gramos estimados. No escribe valores nutricionales: la API resuelve los
slugs contra el catálogo y calcula kcal y macros.

PRIVACIDAD: la imagen solo vive en memoria durante el request. Nunca se loguea, ni
se escribe en disco ni en la base, ni va en mensajes de excepción.

  - `stub`: propuesta fija, sin IA ni nube.
  - `bedrock`: Claude (visión) vía Converse y responde JSON.
"""

from __future__ import annotations

import base64
import json
import logging

from .inference import (
    BEDROCK_MODEL_ID,
    BEDROCK_REGION,
    INFERENCE_PROVIDER,
    MAX_OUTPUT_TOKENS,
    InferenceResult,
    _estimate_tokens,
)

logger = logging.getLogger("nutreitor.agents.food_photo")

_IMAGE_FORMATS = {"image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp"}

_STUB_PROPOSAL = {
    "foodFound": True,
    "items": [
        {"slug": "pan-blanco", "text": "Pan blanco", "grams": 60},
        {"slug": "huevo-duro", "text": "Huevo duro", "grams": 50},
    ],
}

_SYSTEM = (
    "Sos un asistente de nutrición. Mirás la foto de una comida o bebida y estimás qué "
    "hay y cuántos gramos de cada cosa (de lo que se ve, no de lo que podría haber). "
    "Reglas: usá `slug` SOLO si el alimento está en la lista provista, con el slug "
    "exacto; si no está, dejá solo `text` libre en español rioplatense. `grams` es un "
    "número mayor a 0 y hasta 3000. Máximo 20 items. Si la foto no tiene comida ni "
    "bebida, respondé foodFound false y items vacío. No des valores nutricionales. "
    "Respondé SOLO con JSON, sin texto alrededor, con esta forma: "
    '{"foodFound":true,"items":[{"slug":"opcional","text":"Pan blanco","grams":60}]}'
)


def parse_proposal(text: str) -> dict | None:
    """Primer objeto JSON del texto, o None si no parsea o no tiene la forma mínima
    (`foodFound` bool e `items` lista). La validación fina la hace la API con zod."""
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(text[start : end + 1])
    except ValueError:
        return None
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("foodFound"), bool)
        or not isinstance(data.get("items"), list)
    ):
        return None
    return data


def _catalog_block(catalog: list[dict]) -> str:
    lines = ["slug | nombre | grupo"]
    for f in catalog:
        lines.append(f"{f['slug']} | {f['name']} | {f.get('food_group') or f.get('group', '')}")
    return "\n".join(lines)


def _bedrock_analyze(
    image_b64: str, media_type: str, catalog: list[dict]
) -> tuple[dict | None, InferenceResult]:
    import boto3

    model = f"bedrock:{BEDROCK_MODEL_ID}"
    image = {
        "image": {
            "format": _IMAGE_FORMATS[media_type],
            "source": {"bytes": base64.b64decode(image_b64)},
        }
    }
    ask = f"--- Alimentos disponibles ---\n{_catalog_block(catalog)}\n\nAnalizá la foto."
    client = boto3.client("bedrock-runtime", region_name=BEDROCK_REGION)
    resp = client.converse(
        modelId=BEDROCK_MODEL_ID,
        system=[{"text": _SYSTEM}],
        messages=[{"role": "user", "content": [image, {"text": ask}]}],
        inferenceConfig={"maxTokens": max(MAX_OUTPUT_TOKENS, 2048), "temperature": 0.2},
    )
    parts = (resp.get("output") or {}).get("message", {}).get("content") or []
    text = next((p["text"] for p in parts if isinstance(p, dict) and p.get("text")), "")
    proposal = parse_proposal(text)
    usage = resp.get("usage", {})
    return proposal, InferenceResult(
        reply=text,
        input_tokens=usage.get("inputTokens"),
        output_tokens=usage.get("outputTokens"),
        model=model,
        status="ok" if proposal is not None else "error",
    )


def analyze(
    image_b64: str, media_type: str, catalog: list[dict]
) -> tuple[dict | None, InferenceResult]:
    """Propuesta (o None si el provider falló o respondió algo inválido) + resultado
    para el audit."""
    if INFERENCE_PROVIDER == "stub":
        text = json.dumps(_STUB_PROPOSAL, ensure_ascii=False)
        return _STUB_PROPOSAL, InferenceResult(
            reply=text,
            input_tokens=_estimate_tokens(_catalog_block(catalog)),
            output_tokens=_estimate_tokens(text),
            model="stub:food-photo",
        )
    if INFERENCE_PROVIDER == "bedrock":
        try:
            return _bedrock_analyze(image_b64, media_type, catalog)
        except Exception as exc:  # noqa: BLE001 — degradamos cualquier fallo del provider
            # Solo el tipo: el mensaje de la excepción no debe arrastrar la imagen.
            logger.warning("bedrock falló analizando la foto: %s", type(exc).__name__)
            return None, InferenceResult(
                reply="", input_tokens=None, output_tokens=None,
                model=f"bedrock:{BEDROCK_MODEL_ID}", status="error",
            )
    raise RuntimeError(f"INFERENCE_PROVIDER desconocido: {INFERENCE_PROVIDER}")
