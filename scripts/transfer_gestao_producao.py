from __future__ import annotations

import json
import os
import sys
from datetime import date, datetime
from pathlib import Path
from urllib.request import Request, urlopen

from openpyxl import load_workbook


SPREADSHEET_ID = "1WO58NjIIxslftuDX1_CwJP1H4xc7CfrYJHN-Nb1Epw"
TARGET_SHEET = "Base de clientes Ativos"
CHUNK_SIZE = 250


def load_env() -> None:
    path = Path(".env.local")
    if not path.exists():
        raise RuntimeError("Arquivo .env.local não encontrado.")

    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def api_request(action: str, **payload: object) -> object:
    url = os.environ.get("GOOGLE_SHEETS_API_URL", "").strip()
    token = os.environ.get("GOOGLE_SHEETS_API_TOKEN", "").strip()
    if not url or not token:
        raise RuntimeError(
            "Configure GOOGLE_SHEETS_API_URL e GOOGLE_SHEETS_API_TOKEN no .env.local."
        )

    body = {"action": action, "token": token, **payload}
    request = Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=120) as response:
        result = json.loads(response.read().decode("utf-8"))

    if not result.get("ok"):
        raise RuntimeError(result.get("error", "Apps Script rejeitou a operação."))
    return result.get("result")


def serializable(value: object) -> object:
    if isinstance(value, datetime):
        return value.isoformat(sep=" ")
    if isinstance(value, date):
        return value.isoformat()
    if value is None:
        return ""
    if isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


def main() -> None:
    load_env()
    source_path = Path(sys.argv[1] if len(sys.argv) > 1 else "Gestão da Produção.xlsx")
    if not source_path.exists():
        raise RuntimeError(f"Arquivo não encontrado: {source_path}")

    workbook = load_workbook(source_path, read_only=True, data_only=True)
    worksheet = workbook.active
    rows = worksheet.iter_rows(values_only=True)
    source_header = [str(value or "").strip() for value in next(rows)]

    if len(source_header) != 59:
        raise RuntimeError(
            f"A planilha de origem possui {len(source_header)} colunas; esperadas: 59."
        )

    data_rows = [
        [serializable(value) for value in row]
        for row in rows
    ]

    expected_range = f"'{TARGET_SHEET}'!A1:BG1"
    target_header_rows = api_request(
        "readRange",
        spreadsheetId=SPREADSHEET_ID,
        range=expected_range,
    )
    target_header = [str(value or "").strip() for value in target_header_rows[0]]
    if target_header != source_header:
        raise RuntimeError(
            "O cabeçalho da aba de destino não corresponde ao cabeçalho da origem."
        )

    print(f"Origem: {worksheet.title}; linhas de dados: {len(data_rows)}; colunas: 59")
    print(f"Destino: {TARGET_SHEET}; limpando dados antigos abaixo do cabeçalho...")

    api_request(
        "batchClear",
        spreadsheetId=SPREADSHEET_ID,
        ranges=[f"'{TARGET_SHEET}'!A2:BG"],
    )

    for offset in range(0, len(data_rows), CHUNK_SIZE):
        chunk = data_rows[offset : offset + CHUNK_SIZE]
        api_request(
            "appendRows",
            spreadsheetId=SPREADSHEET_ID,
            sheetTitle=TARGET_SHEET,
            values=chunk,
        )
        processed = min(offset + len(chunk), len(data_rows))
        print(f"Transferido: {processed}/{len(data_rows)}")

    print("Transferência concluída.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"ERRO: {error}", file=sys.stderr)
        raise SystemExit(1)
