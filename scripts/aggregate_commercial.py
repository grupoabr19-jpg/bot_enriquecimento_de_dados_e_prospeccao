"""Agrega vendas da Gestão da Produção por CNPJ e família.

Requer um CSV de correspondência com as colunas Cliente,CNPJ. A correspondência
é deliberadamente explícita: o arquivo comercial não contém CNPJ no schema
observado, portanto não fazemos matching aproximado silencioso.
"""

from __future__ import annotations

import argparse
import csv
import re
from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from openpyxl import load_workbook


def normalize_text(value: object) -> str:
    return " ".join(str(value or "").strip().upper().split())


def normalize_cnpj(value: object) -> str:
    digits = re.sub(r"\D", "", str(value or ""))
    return digits.zfill(14) if digits else ""


def decimal(value: object) -> Decimal:
    if value in (None, ""):
        return Decimal("0")
    try:
        return Decimal(str(value).replace(",", "."))
    except InvalidOperation:
        return Decimal("0")


def parse_date(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def load_mapping(path: Path) -> dict[str, str]:
    mapping: dict[str, str] = {}
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            client = normalize_text(row.get("Cliente"))
            cnpj = normalize_cnpj(row.get("CNPJ"))
            if client and cnpj:
                mapping[client] = cnpj
    return mapping


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default="Gestão da Produção.xlsx")
    parser.add_argument("--mapping", required=True, help="CSV exportado da aba Base de clientes")
    parser.add_argument("--output", default="data/comercial-12m-por-cnpj-familia.csv")
    args = parser.parse_args()

    mapping = load_mapping(Path(args.mapping))
    workbook = load_workbook(args.input, read_only=True, data_only=True)
    sheet = workbook.active
    rows = sheet.iter_rows(values_only=True)
    header = list(next(rows))
    columns = {str(value).strip(): index for index, value in enumerate(header)}
    required = ["Cliente", "Familia", "Data Nota Fiscal", "Peso NF", "Fat R$", "Status"]
    missing = [name for name in required if name not in columns]
    if missing:
        raise SystemExit(f"Colunas ausentes no Excel: {', '.join(missing)}")

    data = list(rows)
    dates = [parse_date(row[columns["Data Nota Fiscal"]]) for row in data]
    dates = [value for value in dates if value]
    if not dates:
        raise SystemExit("Nenhuma Data Nota Fiscal válida foi encontrada.")
    end = max(dates)
    start = end - timedelta(days=365)

    totals: dict[tuple[str, str], dict[str, object]] = defaultdict(
        lambda: {"rows": 0, "months": set(), "weight": Decimal("0"), "revenue": Decimal("0")}
    )
    unmatched: dict[str, int] = defaultdict(int)
    for row in data:
        client = normalize_text(row[columns["Cliente"]])
        cnpj = mapping.get(client, "")
        date = parse_date(row[columns["Data Nota Fiscal"]])
        if not date or date < start or date > end:
            continue
        if normalize_text(row[columns["Status"]]) not in {"NF EMITIDA", "FECHADA", "ATENDIDA"}:
            continue
        if not cnpj:
            unmatched[client] += 1
            continue
        family = normalize_text(row[columns["Familia"]]) or "SEM_FAMILIA"
        item = totals[(cnpj, family)]
        item["rows"] = int(item["rows"]) + 1
        item["months"].add(date.strftime("%Y-%m"))
        item["weight"] += decimal(row[columns["Peso NF"]])
        item["revenue"] += decimal(row[columns["Fat R$"]])

    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle, delimiter=";")
        writer.writerow(["CNPJ", "Familia", "Periodo Inicio", "Periodo Fim", "Linhas Faturadas", "Meses Com Compra", "Peso NF", "Fat R$", "Cobertura Cliente"])
        for (cnpj, family), item in sorted(totals.items()):
            writer.writerow([
                cnpj, family, start.date().isoformat(), end.date().isoformat(), item["rows"],
                len(item["months"]), f"{item['weight']:.3f}", f"{item['revenue']:.2f}", "MAPEADO",
            ])

    print(f"Registros agregados: {len(totals)}")
    print(f"Clientes sem correspondência: {len([x for x in unmatched if x])}")
    print(f"Saída: {output}")


if __name__ == "__main__":
    main()
