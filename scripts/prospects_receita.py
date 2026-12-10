"""Busca prospects por CNAE e município na base aberta da Receita Federal.

Consulta os Parquets públicos do CNPJ Aberto com DuckDB e só materializa
registros que atendem aos filtros. A etapa de enriquecimento pela BrasilAPI
continua separada para não sobrecarregar a fonte de descoberta.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
from pathlib import Path

import duckdb


BASE = "https://huggingface.co/datasets/cnpjaberto/cnpj-dados-receita-brasil-2026-09/resolve/main/estabelecimentos/estabelecimentos{part}.parquet"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cnae", action="append", required=True)
    parser.add_argument("--municipio", action="append", required=True)
    parser.add_argument("--uf", action="append", required=True)
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--exclude-cnpjs", help="CSV com coluna cnpj para avançar além dos registros já conhecidos")
    parser.add_argument("--output", default="data/prospects-receita.csv")
    args = parser.parse_args()

    cnaes = [str(value).zfill(7) for value in args.cnae]
    municipios = [str(value).upper() for value in args.municipio]
    ufs = [str(value).upper() for value in args.uf]
    con = duckdb.connect()
    placeholders_cnae = ",".join("?" for _ in cnaes)
    placeholders_municipio = ",".join("?" for _ in municipios)
    placeholders_uf = ",".join("?" for _ in ufs)
    excluded_cnpjs: set[str] = set()
    if args.exclude_cnpjs:
        with open(args.exclude_cnpjs, encoding="utf-8-sig", newline="") as handle:
            for row in csv.DictReader(handle):
                value = re.sub(r"[^0-9A-Z]", "", str(row.get("cnpj", "")).upper())
                if value:
                    excluded_cnpjs.add(value)

    con.execute("CREATE TEMP TABLE known_cnpjs (cnpj VARCHAR)")
    if excluded_cnpjs:
        con.executemany(
            "INSERT INTO known_cnpjs VALUES (?)",
            [(value,) for value in sorted(excluded_cnpjs)],
        )

    sql = f"""
        SELECT
          cnpj_basico || cnpj_ordem || cnpj_dv AS cnpj,
          nome_fantasia,
          situacao_cadastral,
          cnae_fiscal_principal,
          cnae_fiscal_secundaria,
          municipio,
          uf,
          ddd1,
          telefone1,
          ddd2,
          telefone2,
          correio_eletronico
        FROM read_parquet(?) AS establishments
        WHERE situacao_cadastral = '02'
          AND cnae_fiscal_principal IN ({placeholders_cnae})
          AND municipio IN ({placeholders_municipio})
          AND uf IN ({placeholders_uf})
          AND NOT EXISTS (
            SELECT 1
            FROM known_cnpjs
            WHERE known_cnpjs.cnpj =
              establishments.cnpj_basico || establishments.cnpj_ordem || establishments.cnpj_dv
          )
        LIMIT ?
    """
    output_rows: list[tuple] = []
    for part in range(10):
        url = BASE.format(part=part)
        output_rows.extend(
            con.execute(sql, [url, *cnaes, *municipios, *ufs, args.limit - len(output_rows)]).fetchall()
        )
        if len(output_rows) >= args.limit:
            break

    fields = [
        "cnpj", "nome_fantasia", "situacao_cadastral", "cnae_principal",
        "cnae_secundario", "municipio", "uf", "ddd1", "telefone1",
        "ddd2", "telefone2", "email",
    ]
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(fields)
        writer.writerows(output_rows)
    print(json.dumps({"found": len(output_rows), "output": str(output)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
