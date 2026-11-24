"""Extrai os prompts já sanitizados e verifica a igualdade com o export principal."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[2]
raw = next((root / 'workflows' / 'Ocullare' / 'IA PRODUCAO').glob('*rKq5wekBpPich4zw.json'))
workflow = json.loads(raw.read_text(encoding='utf-8-sig'))
workflow = workflow[0] if isinstance(workflow, list) else workflow
records = json.loads((root / 'diagnostico' / 'prompts-ferramentas.json').read_text(encoding='utf-8'))
target = root / 'api' / 'prompts'
target.mkdir(exist_ok=True)
for name, filename in [('AI Agent', 'consultas.txt'), ('AI Agent - Exames', 'exames.txt')]:
    original = next(n for n in workflow['nodes'] if n['name'] == name)['parameters']['options']['systemMessage']
    clean = next(n for n in records if n['workflow'] == workflow['id'] and n['node'] == name)['parameters']['options']['systemMessage']
    if original != clean:
        raise RuntimeError('Prompt sanitizado difere do original; revisar antes de extrair.')
    (target / filename).write_text(clean, encoding='utf-8', newline='')
print('Prompts extraídos e comparados com o fluxo fixo.')
