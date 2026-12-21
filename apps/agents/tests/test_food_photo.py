import base64
from unittest.mock import MagicMock, patch

from app import food_photo
from app.food_photo import analyze, parse_proposal

CATALOG = [{"slug": "pan-blanco", "name": "Pan blanco", "food_group": "cereales"}]


def test_parse_proposal_valido():
    assert parse_proposal('bla {"foodFound": true, "items": []} bla') == {"foodFound": True, "items": []}


def test_parse_proposal_roto_devuelve_none():
    assert parse_proposal("no es json") is None
    assert parse_proposal('{"items": []}') is None
    assert parse_proposal('{"foodFound": "si", "items": []}') is None
    assert parse_proposal('{"foodFound": true, "items": {}}') is None


def test_stub_propone_slugs_del_catalogo():
    with patch.object(food_photo, "INFERENCE_PROVIDER", "stub"):
        proposal, result = analyze("aGk=", "image/jpeg", CATALOG)
    assert proposal["foodFound"] is True
    assert [i["slug"] for i in proposal["items"]] == ["pan-blanco", "huevo-duro"]
    assert result.status == "ok"


def _bedrock_response(text):
    return {
        "output": {"message": {"content": [{"text": text}]}},
        "usage": {"inputTokens": 100, "outputTokens": 20},
    }


def test_bedrock_manda_bloque_image_con_bytes_decodificados():
    raw = b"\xff\xd8fakejpeg"
    client = MagicMock()
    client.converse.return_value = _bedrock_response('{"foodFound": true, "items": [{"text": "Mate", "grams": 200}]}')
    boto3 = MagicMock()
    boto3.client.return_value = client
    with patch.object(food_photo, "INFERENCE_PROVIDER", "bedrock"), patch.dict("sys.modules", {"boto3": boto3}):
        proposal, result = analyze(base64.b64encode(raw).decode(), "image/jpeg", CATALOG)
    assert proposal == {"foodFound": True, "items": [{"text": "Mate", "grams": 200}]}
    assert result.status == "ok" and result.input_tokens == 100
    content = client.converse.call_args.kwargs["messages"][0]["content"]
    assert content[0] == {"image": {"format": "jpeg", "source": {"bytes": raw}}}
    assert "pan-blanco" in content[1]["text"]
    assert base64.b64encode(raw).decode() not in result.reply


def test_bedrock_json_roto_devuelve_none_y_error():
    client = MagicMock()
    client.converse.return_value = _bedrock_response("no sé")
    boto3 = MagicMock()
    boto3.client.return_value = client
    with patch.object(food_photo, "INFERENCE_PROVIDER", "bedrock"), patch.dict("sys.modules", {"boto3": boto3}):
        proposal, result = analyze("aGk=", "image/png", CATALOG)
    assert proposal is None
    assert result.status == "error"


def test_bedrock_excepcion_no_filtra_la_imagen():
    client = MagicMock()
    client.converse.side_effect = RuntimeError("boom")
    boto3 = MagicMock()
    boto3.client.return_value = client
    with patch.object(food_photo, "INFERENCE_PROVIDER", "bedrock"), patch.dict("sys.modules", {"boto3": boto3}):
        proposal, result = analyze("aGk=", "image/webp", CATALOG)
    assert proposal is None
    assert result.status == "error"
    assert result.reply == ""
