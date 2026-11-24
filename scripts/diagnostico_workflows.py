"""Diagnóstico estático offline. Não executa workflows nem acessa integrações."""
import collections
import hashlib
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'workflows' / 'Ocullare'
OUT = ROOT / 'diagnostico'
MAIN = ['rKq5wekBpPich4zw', 'C67LlDqLUNscK4Yg']
secrets = set()

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()

def discover(value):
    if isinstance(value, dict):
        if str(value.get('name', '')).lower() in ['authorization', 'apikey', 'api-key', 'x-api-key', 'token']:
            v = value.get('value')
            if isinstance(v, str) and not v.startswith('=') and len(v) > 5:
                secrets.add(v)
        for k, v in value.items():
            if re.search(r'^(password|apiKey|accessToken|secret|token)$', k, re.I) and isinstance(v, str) and len(v) > 5 and not v.startswith('='):
                secrets.add(v)
            discover(v)
    elif isinstance(value, list):
        for v in value:
            discover(v)
    elif isinstance(value, str):
        for match in re.finditer(r'''(?i)(?:botKey|apiKey|accessToken|password|secret)\s*[:=]\s*['"]([^'"]+)['"]''', value):
            secrets.add(match.group(1))

def clean(value, key=''):
    if key in ['credentials', 'pinData', 'staticData']:
        return '[OMITIDO: credenciais/dados de execução]'
    if re.search(r'^(password|apiKey|accessToken|secret|token|webhookId)$', key, re.I):
        return '[SEGREDO OMITIDO]'
    if isinstance(value, dict):
        if str(value.get('name', '')).lower() in ['authorization', 'apikey', 'api-key', 'x-api-key', 'token']:
            return {'name': value['name'], 'value': '[SEGREDO OMITIDO]'}
        return {k: clean(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, str):
        for secret in sorted(secrets, key=len, reverse=True):
            value = value.replace(secret, '[SEGREDO OMITIDO]')
        value = re.sub(r'(?i)Bearer\s+[A-Za-z0-9._~+/=-]+', 'Bearer [OMITIDO]', value)
        value = re.sub(r'''(?i)(\bfrom\s*:\s*['"])\d+(['"])''', r'\1[REMETENTE DO CANAL]\2', value)
        value = re.sub(r'\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|(?<!\w)\d{11,14}(?!\w)', '[DADO NUMÉRICO OMITIDO]', value)
        value = re.sub(r'\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b', '[EMAIL OMITIDO]', value)
        value = re.sub(r'(?i)([?&](?:token|key|apikey|secret)=)[^&\s\"\']+', r'\1[OMITIDO]', value)
    return value

def edges(w):
    result = []
    for src, kinds in w.get('connections', {}).items():
        for kind, ports in kinds.items():
            for port, targets in enumerate(ports):
                for t in targets:
                    result.append({'source': src, 'kind': kind, 'output': port, 'target': t['node'], 'input': t.get('index', 0)})
    return result

def analyze(w, path):
    nodes = {n['name']: n for n in w['nodes']}
    es = edges(w)
    entries = [n['name'] for n in w['nodes'] if any(t in n['type'].lower() for t in ['webhook', 'trigger'])]
    reachable = set(entries)
    # Main edges are execution direction; AI edges point from providers/tools toward consumers.
    changed = True
    while changed:
        changed = False
        for e in es:
            a, b = (e['source'], e['target']) if e['kind'] == 'main' else (e['target'], e['source'])
            if a in reachable and not nodes.get(a, {}).get('disabled') and b in nodes and b not in reachable:
                reachable.add(b)
                changed = True
    ns, calls = [], []
    for n in w['nodes']:
        p = n.get('parameters', {})
        status = 'disabled' if n.get('disabled') else ('potentially_reachable' if n['name'] in reachable else 'unreachable_static')
        item = {'name': n['name'], 'id': n.get('id'), 'type': n['type'], 'typeVersion': n.get('typeVersion'), 'status': status,
                'parameters': clean(p), 'errorHandling': {k: n[k] for k in ['onError', 'continueOnFail', 'retryOnFail', 'maxTries', 'waitBetweenTries'] if k in n},
                'credentialTypes': sorted(n.get('credentials', {})), 'sha256_parameters_original': digest(p)}
        if 'webhook' in n['type'].lower() and 'path' in item['parameters']:
            item['parameters']['path'] = '[CAMINHO WEBHOOK OMITIDO]'
        ns.append(item)
        if 'workflowId' in p:
            target = p['workflowId']
            target = target.get('value') if isinstance(target, dict) else target
            calls.append({'node': n['name'], 'target': target, 'status': status, 'dynamic': not isinstance(target, str) or target.startswith('=')})
    return {'id': w.get('id'), 'name': w.get('name'), 'file': path, 'active': w.get('active'), 'sha256_original': digest(w),
            'entries': entries, 'nodes': ns, 'edges': es, 'calls': calls}

def save(name, data):
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

def main():
    OUT.mkdir(exist_ok=True)
    records = []
    files = sorted(SOURCE.rglob('*.json'))
    for path in files:
        data = json.loads(path.read_text(encoding='utf-8-sig'))
        for w in data if isinstance(data, list) else [data]:
            if 'nodes' in w:
                discover(w)
                records.append((w, str(path.relative_to(ROOT))))
    workflows = [analyze(w, p) for w, p in records]
    by_id = {w['id']: w for w in workflows}
    assert len(by_id) == len(workflows), 'IDs duplicados na fonte'
    assert all(i in by_id for i in MAIN), 'Fluxos principais ausentes'
    save('inventario.json', workflows)
    dependencies = [{'source': w['id'], 'file': w['file'], **c, 'present': c['target'] in by_id} for w in workflows for c in w['calls']]
    save('dependencias.json', dependencies)
    closure = set(MAIN)
    while True:
        new = {d['target'] for d in dependencies if d['source'] in closure and d['status'] == 'potentially_reachable' and not d['dynamic']}
        if new <= closure:
            break
        closure |= new
    save('escopo.json', {'main': MAIN, 'potentially_reachable_closure': sorted(closure), 'outside_closure': sorted(set(by_id) - closure), 'missing': [d for d in dependencies if not d['present']]})
    prompts = []
    contracts = []
    for w in workflows:
        for n in w['nodes']:
            evidence = {'workflow': w['id'], 'file': w['file'], 'node': n['name'], 'status': n['status']}
            p = n['parameters']
            if any(x in n['type'] for x in ['agent', 'toolWorkflow', 'vectorStore']):
                prompts.append({**evidence, 'parameters': p, 'sha256_parameters_original': n['sha256_parameters_original']})
            if any(x in n['type'] for x in ['httpRequest', 'redis', 'postgres', 'vectorStore', 'lmChat', 'embeddings', 'memory', 'webhook', 'wait']):
                contracts.append({**evidence, 'type': n['type'], 'parameters': p, 'errorHandling': n['errorHandling'], 'credentialTypes': n['credentialTypes']})
    save('prompts-ferramentas.json', prompts)
    save('contratos-estados-integracoes.json', contracts)
    a, b = [by_id[i] for i in MAIN]
    an, bn = [{n['name']: n for n in w['nodes']} for w in [a, b]]
    diff = []
    for name in sorted(an.keys() | bn.keys()):
        x, y = an.get(name), bn.get(name)
        if not x or not y or x['sha256_parameters_original'] != y['sha256_parameters_original'] or x['status'] != y['status']:
            diff.append({'node': name, 'fixo': x, 'movel': y})
    save('comparacao-canais.json', {'nodes': diff, 'edges_only_fixo': [e for e in a['edges'] if e not in b['edges']], 'edges_only_movel': [e for e in b['edges'] if e not in a['edges']]})
    copies = []
    for path in sorted((ROOT / 'workflow-principal').glob('*.json')):
        data = json.loads(path.read_text(encoding='utf-8-sig'))
        for w in data if isinstance(data, list) else [data]:
            if w.get('id') in by_id:
                original = next(raw for raw, _ in records if raw['id'] == w['id'])
                copies.append({'file': str(path.relative_to(ROOT)), 'id': w['id'], 'equal': w == original,
                               'different_top_level_keys': [k for k in sorted(w.keys() | original.keys()) if w.get(k) != original.get(k)],
                               'nodes_equal': w['nodes'] == original['nodes'], 'connections_equal': w.get('connections') == original.get('connections')})
    save('comparacao-copias.json', copies)
    comparisons = []
    for old, new in [('sDTtOAknoepIasII', 'bLUG8rpxJQmOAKTN'), ('f7OJhXVIRBONVhkW', 'D4QsfsMSUgPaVWx0'), ('dS2DshBoVQbmKVje', '0KgilJgC81kUVFUU')]:
        x, y = by_id[old], by_id[new]
        comparisons.append({'old': old, 'selected': new, 'old_file': x['file'], 'selected_file': y['file'],
                            'old_nodes': x['nodes'], 'selected_nodes': y['nodes'],
                            'old_edges': x['edges'], 'selected_edges': y['edges']})
    save('comparacao-versoes.json', comparisons)
    effects = []
    for w in workflows:
        for n in w['nodes']:
            if n['type'].endswith('httpRequest'):
                p = n['parameters']
                method = p.get('method', 'GET')
                effects.append({'workflow': w['id'], 'file': w['file'], 'node': n['name'], 'status': n['status'],
                                'method': method, 'url': p.get('url'), 'effect': 'read' if method in ['GET', 'HEAD', 'OPTIONS'] else 'write',
                                'contract': p, 'response_consumers': [e['target'] for e in w['edges'] if e['source'] == n['name'] and e['kind'] == 'main']})
    save('operacoes-http.json', effects)
    lines = ['INVENTÁRIO E EVIDÊNCIAS — OCULLARE', '', f'{len(files)} arquivos JSON; {len(workflows)} workflows; {sum(len(w["nodes"]) for w in workflows)} nós.',
             'Análise estática: alcançável significa possibilidade estrutural, não execução comprovada.',
             'Arestas AI são percorridas do consumidor para ferramenta/modelo/memória. Condições não são avaliadas.',
             'Nós desabilitados não são expandidos; eventual bypass do runtime n8n exige validação.',
             'Saída omite credenciais, pinData e staticData; textos podem conter redações identificadas.', '']
    for w in workflows:
        counts = collections.Counter(n['status'] for n in w['nodes'])
        lines += [f'{w["id"]} | {w["name"]} | active={w["active"]}', f'Arquivo: {w["file"]}', f'Nós: {len(w["nodes"])}; conexões: {len(w["edges"])}; {dict(counts)}', f'Entradas: {w["entries"]}']
        for c in w['calls']:
            lines.append(f'  {c["node"]} -> {c["target"]} [{c["status"]}] presente={c["target"] in by_id}')
        lines.append('')
    (OUT / 'inventario.txt').write_text('\n'.join(lines), encoding='utf-8')
    print(json.dumps({'files': len(files), 'workflows': len(workflows), 'nodes': sum(len(w['nodes']) for w in workflows),
                      'main_closure': len(closure), 'missing': [d for d in dependencies if not d['present']],
                      'channel_different_nodes': [d['node'] for d in diff], 'copies': copies}, ensure_ascii=True, indent=2))

if __name__ == '__main__':
    main()
