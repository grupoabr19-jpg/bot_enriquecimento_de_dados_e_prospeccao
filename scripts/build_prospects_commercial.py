"""Produz prospects comerciais a partir de Receita + clientes ABR + histórico.

Entradas:
- prospects Receita/BrasilAPI em CSV;
- clientes enriquecidos exportados da aba Clientes Enriquecidos;
- Gestão da Produção.xlsx;
- correspondência Cliente -> CNPJ exportada da Base de clientes.

A saída é local e auditável. Nenhuma planilha é alterada por este script.
"""

from __future__ import annotations

import argparse
import csv
import json
from concurrent.futures import ThreadPoolExecutor
import re
import time
import urllib.error
import urllib.request
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path

from openpyxl import load_workbook


def norm(value: object) -> str:
    text = unicodedata.normalize("NFKD", str(value or ""))
    text = "".join(char for char in text if not unicodedata.combining(char))
    return " ".join(text.upper().strip().split())


def cnpj(value: object) -> str:
    digits = re.sub(r"\D", "", str(value or ""))
    return digits.zfill(14) if digits else ""


def number(value: object) -> Decimal:
    try:
        return Decimal(str(value or 0).replace(",", "."))
    except Exception:
        return Decimal(0)


def date_value(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return value
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except Exception:
        return None


def fetch_provider(url: str) -> dict[str, object]:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "GrupoABR-Prospeccao/1.0", "Accept": "application/json"},
    )
    for attempt in range(2):
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                data = json.loads(response.read().decode("utf-8"))
                return data if isinstance(data, dict) else {}
        except urllib.error.HTTPError as error:
            if error.code not in {429, 500, 502, 503, 504} or attempt == 1:
                return {}
            time.sleep(1)
        except (urllib.error.URLError, TimeoutError):
            if attempt == 1:
                return {}
            time.sleep(1)
    return {}


def fetch_company(key: str) -> tuple[dict[str, object], str]:
    providers = [
        (f"https://minhareceita.org/{key}", "Minha Receita"),
        (f"https://brasilapi.com.br/api/cnpj/v1/{key}", "BrasilAPI"),
    ]
    for url, source in providers:
        company = fetch_provider(url)
        if company.get("razao_social"):
            return company, source
    return {}, ""


def read_csv(path: str) -> list[dict[str, str]]:
    with open(path, encoding="utf-8-sig", newline="") as handle:
        sample = handle.read(4096)
        handle.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;")
        except csv.Error:
            dialect = csv.excel
            dialect.delimiter = ";" if sample.splitlines() and sample.splitlines()[0].count(";") > sample.splitlines()[0].count(",") else ","
        return list(csv.DictReader(handle, dialect=dialect))


def load_clients(path: str) -> dict[str, dict[str, object]]:
    clients: dict[str, dict[str, object]] = {}
    for row in read_csv(path):
        key = cnpj(row.get("CNPJ"))
        if not key:
            continue
        codes = {x for x in re.findall(r"\d{7}", row.get("CNAEs Secundários", ""))}
        primary = re.search(r"\d{7}", row.get("CNAE Principal", ""))
        if primary:
            codes.add(primary.group())
        clients[key] = {
            "name": row.get("Razão Social") or row.get("Nome / Razão Social") or "",
            "codes": codes,
            "primary": primary.group() if primary else "",
            "segment": row.get("Segmento", "").strip(),
        }
    return clients


def load_name_map(path: str) -> dict[str, str]:
    result = {}
    for row in read_csv(path):
        key = norm(row.get("Cliente"))
        value = cnpj(row.get("CNPJ"))
        if key and value:
            result[key] = value
    return result


def load_sales(path: str, name_map: dict[str, str]) -> tuple[dict[str, dict[str, object]], datetime, int]:
    book = load_workbook(path, read_only=True, data_only=True)
    rows = book.active.iter_rows(values_only=True)
    header = list(next(rows))
    col = {str(value).strip(): index for index, value in enumerate(header)}
    required = ["Cliente", "Familia", "Data Nota Fiscal", "Peso NF", "Fat R$", "Status"]
    missing = [item for item in required if item not in col]
    if missing:
        raise SystemExit(f"Colunas ausentes no histórico: {', '.join(missing)}")
    raw = list(rows)
    dates = [date_value(row[col["Data Nota Fiscal"]]) for row in raw]
    dates = [item for item in dates if item]
    if not dates:
        raise SystemExit("O histórico não possui datas de nota fiscal válidas.")
    end = max(dates)
    start = end - timedelta(days=365)
    sales: dict[str, dict[str, object]] = defaultdict(lambda: {"families": Counter(), "weight": Decimal(0), "revenue": Decimal(0), "months": set()})
    unmatched = 0
    for row in raw:
        issued = date_value(row[col["Data Nota Fiscal"]])
        if not issued or issued < start or issued > end:
            continue
        if norm(row[col["Status"]]) not in {"NF EMITIDA", "FECHADA", "ATENDIDA"}:
            continue
        key = name_map.get(norm(row[col["Cliente"]]))
        if not key:
            unmatched += 1
            continue
        family = norm(row[col["Familia"]]) or "SEM FAMILIA"
        item = sales[key]
        item["families"][family] += 1
        item["weight"] += number(row[col["Peso NF"]])
        item["revenue"] += number(row[col["Fat R$"]])
        item["months"].add(issued.strftime("%Y-%m"))
    return sales, end, unmatched


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--prospects", default="data/prospects-varejo.csv")
    parser.add_argument("--clients", required=True, help="Export da aba Clientes Enriquecidos")
    parser.add_argument("--mapping", default="data/cliente-cnpj.csv")
    parser.add_argument("--production", default="Gestão da Produção.xlsx")
    parser.add_argument("--output", default="data/prospects-comerciais.csv")
    args = parser.parse_args()

    clients = load_clients(args.clients)
    name_map = load_name_map(args.mapping) if Path(args.mapping).exists() else {}
    for client_key, profile in clients.items():
        client_name = norm(profile["name"])
        if client_name:
            name_map.setdefault(client_name, client_key)
    sales, end, unmatched = load_sales(args.production, name_map)
    prospects = read_csv(args.prospects)
    client_cnpjs = set(clients)
    output_rows: list[dict[str, object]] = []
    api_cache: dict[str, tuple[dict[str, object], str]] = {}
    prospect_keys = {cnpj(row.get("cnpj")) for row in prospects if cnpj(row.get("cnpj"))}
    with ThreadPoolExecutor(max_workers=5) as executor:
        results = executor.map(fetch_company, sorted(prospect_keys))
        api_cache.update(zip(sorted(prospect_keys), results))

    for prospect in prospects:
        key = cnpj(prospect.get("cnpj"))
        company, cadastro_source = api_cache.get(key, ({}, ""))
        codes = set(re.findall(r"\d{7}", prospect.get("cnae_principal", "")))
        codes.update(re.findall(r"\d{7}", prospect.get("cnae_secundario", "")))
        comparable: list[tuple[int, str]] = []
        for client_key, profile in clients.items():
            overlap = len(codes & profile["codes"])
            if overlap:
                comparable.append((overlap + (2 if profile["primary"] in codes else 0), client_key))
        comparable.sort(reverse=True)
        top = [client_key for _, client_key in comparable[:25]]
        family_counter = Counter()
        segments = Counter()
        for client_key in top:
            family_counter.update(sales.get(client_key, {}).get("families", {}))
            segment = clients[client_key]["segment"]
            if segment:
                segments[segment] += 1
        recommended = [name for name, _ in family_counter.most_common(5)]
        top_score = comparable[0][0] if comparable else 0
        confidence = "ALTA" if len(top) >= 5 and top_score >= 3 and segments else "MEDIA" if top else "BAIXA"
        if key in client_cnpjs:
            decision, reason = "EXCLUIDO", "CLIENTE_EXISTENTE"
        elif not key:
            decision, reason = "REVISAO", "CNPJ_INVALIDO"
        elif not top:
            decision, reason = "REVISAO", "CNAE_SEM_COMPARAVEIS"
        else:
            decision, reason = "PUBLICADO", "CNAE_COMPARAVEL" if segments else "CNAE_COMPARAVEL_SEGMENTO_NAO_ROTULADO"
        output_rows.append({
            "CNPJ": key,
            "Razao Social": company.get("razao_social", ""),
            "Nome Fantasia": company.get("nome_fantasia") or prospect.get("nome_fantasia", ""),
            "Telefone": " | ".join(str(company.get(field, "")) for field in ("ddd_telefone_1", "ddd_telefone_2") if company.get(field)) ,
            "Email": company.get("email") or prospect.get("email", ""),
            "Endereco": ", ".join(str(company.get(field, "")) for field in ("logradouro", "numero", "complemento", "bairro") if company.get(field)),
            "CEP": company.get("cep", ""),
            "Cidade": company.get("municipio", ""),
            "UF": company.get("uf") or prospect.get("uf", ""),
            "CNAE Principal": company.get("cnae_fiscal") or prospect.get("cnae_principal", ""),
            "CNAEs Secundarios": " | ".join(str(item.get("codigo", "")) for item in company.get("cnaes_secundarios", []) if isinstance(item, dict)) or prospect.get("cnae_secundario", ""),
            "Segmento Provavel": segments.most_common(1)[0][0] if segments else "SEM_SEGMENTO_ROTULADO",
            "Familias Sugeridas": " | ".join(recommended),
            "Clientes Comparaveis": len(top),
            "Peso Comparaveis 12m": "",
            "Faturamento Comparaveis 12m": "",
            "Confianca": confidence,
            "Decisao": decision,
            "Motivo": reason if company else "FONTES_CADASTRAIS_INDISPONIVEIS",
            "Fonte Cadastro": cadastro_source,
            "Fonte": f"Receita + {cadastro_source} + Clientes ABR + Gestao da Producao" if company else "Receita + Clientes ABR + Gestao da Producao",
            "Periodo Ate": end.date().isoformat(),
        })

    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w", encoding="utf-8-sig", newline="") as handle:
        fields = list(output_rows[0]) if output_rows else ["CNPJ"]
        writer = csv.DictWriter(handle, fieldnames=fields, delimiter=";")
        writer.writeheader()
        writer.writerows(output_rows)
    print(f"Prospects processados: {len(output_rows)}")
    print(f"Publicados: {sum(row['Decisao'] == 'PUBLICADO' for row in output_rows)}")
    print(f"Em revisão: {sum(row['Decisao'] == 'REVISAO' for row in output_rows)}")
    print(f"Excluídos: {sum(row['Decisao'] == 'EXCLUIDO' for row in output_rows)}")
    print(f"Linhas comerciais sem correspondência: {unmatched}")
    print(f"Saída: {output}")


if __name__ == "__main__":
    main()
