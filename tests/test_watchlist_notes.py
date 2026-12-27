from pathlib import Path

from fastapi.testclient import TestClient

from pakistan_stock import api as api_module
from pakistan_stock.database import initialize
from pakistan_stock.monitoring import (
    create_stock_note,
    delete_stock_note,
    list_stock_notes,
    list_watchlist,
    update_stock_note,
)


def test_stock_notes_crud_and_autowatch(tmp_path: Path, monkeypatch) -> None:
    db_path = tmp_path / "watch.sqlite3"
    initialize(db_path)

    # Creating a note automatically adds the symbol to watchlist/favorites
    note = create_stock_note(
        "POL",
        title="Q2 earnings thesis",
        content="Watch **Brent** and *payout* ratio.\n- Strong cash yield",
        db_path=db_path,
    )
    assert note["symbol"] == "POL"
    assert note["title"] == "Q2 earnings thesis"
    assert [w["symbol"] for w in list_watchlist(db_path)] == ["POL"]

    updated = update_stock_note(note["id"], title="Updated thesis", content="**Updated** body", db_path=db_path)
    assert updated["title"] == "Updated thesis"
    assert updated["content"] == "**Updated** body"
    assert len(list_stock_notes("POL", db_path=db_path)) == 1

    # Verify API endpoints
    monkeypatch.setattr(api_module, "_db_path", lambda: db_path)
    client = TestClient(api_module.app)

    res = client.get("/api/watchlist/enriched")
    assert res.status_code == 200
    items = res.json()["items"]
    assert len(items) == 1
    assert items[0]["symbol"] == "POL"
    assert items[0]["note_count"] == 1

    res_create = client.post("/api/notes", json={"symbol": "OGDC", "title": "Entry plan", "content": "*Accumulate* near 270"})
    assert res_create.status_code == 201
    new_id = res_create.json()["note"]["id"]

    res_list = client.get("/api/notes?symbol=OGDC")
    assert res_list.status_code == 200
    assert len(res_list.json()["notes"]) == 1

    res_del = client.delete(f"/api/notes/{new_id}")
    assert res_del.status_code == 200
    assert res_del.json()["deleted"] is True

    assert delete_stock_note(note["id"], db_path=db_path) is True
    assert list_stock_notes("POL", db_path=db_path) == []
