import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

type Line = { text: string; y: number };

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/:$/, '');
const sectionEnd = /^(?:olho\(s\) a examinar|olhos? a examinar|indicacao clinica(?: \/ observacoes)?|observacoes|data|assinatura(?: e carimbo do medico solicitante)?)$/;
const nameLine = /^[\p{L}][\p{L}\p{M}\d .(),/\-–—+]{1,199}$/u;

// Aceita apenas pedidos de texto livre. Formulários com marcações, imagens ou
// elementos gráficos na seção precisam da leitura visual.
export async function extractExplicitExamSection(bytes: Buffer): Promise<string | null> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true });
  try {
    const document = await task.promise;
    if (document.numPages !== 1) return null;
    const page = await document.getPage(1);
    if (page.rotate !== 0 || (await page.getAnnotations()).length) return null;
    const { items } = await page.getTextContent();
    const lines: Line[] = [];
    let text = '', y = 0;
    for (const item of items) {
      if (!('str' in item)) continue;
      if (item.str.trim() && !text.trim()) y = item.transform[5]!;
      text += item.str;
      if (item.hasEOL) {
        if (text.trim()) lines.push({ text: text.trim(), y });
        text = '';
      }
    }
    if (text.trim()) lines.push({ text: text.trim(), y });
    const headings = lines.filter(line => normalize(line.text) === 'exames solicitados');
    if (headings.length !== 1) return null;
    const heading = headings[0]!;
    const start = lines.indexOf(heading);
    const end = lines.findIndex((line, i) => i > start && sectionEnd.test(normalize(line.text)));
    if (end <= start + 1 || end - start > 11) return null;
    const names = lines.slice(start + 1, end);
    const bottom = lines[end]!.y;
    if (names.some((line, i) => !nameLine.test(line.text) || /^x\s/i.test(line.text) || /\d{5,}/.test(line.text) ||
      line.y <= bottom || line.y >= heading.y || (i > 0 && line.y >= names[i - 1]!.y))) return null;

    const { fnArray, argsArray } = await page.getOperatorList();
    const textOps = new Set<number>([OPS.beginText, OPS.endText, OPS.dependency, OPS.setFont, OPS.setLeading,
      OPS.setTextMatrix, OPS.showText, OPS.nextLine, OPS.moveText, OPS.setCharSpacing, OPS.setWordSpacing,
      OPS.setHScale, OPS.setTextRise, OPS.setFillRGBColor, OPS.setStrokeRGBColor, OPS.setLineWidth,
      OPS.save, OPS.restore]);
    for (let i = 0; i < fnArray.length; i++) {
      const op = fnArray[i]!, args = argsArray[i];
      if (textOps.has(op)) continue;
      if (op === OPS.transform && args?.length === 6 && args.every((value: number, j: number) => value === [1, 0, 0, 1, 0, 0][j])) continue;
      if (op === OPS.constructPath && args?.[0] === OPS.endPath && !args[2]) continue;
      if (op === OPS.constructPath && args?.[0] === OPS.stroke && args[2]?.length === 4) {
        const [, minY, , maxY] = args[2];
        if (minY === maxY && (maxY < bottom || minY > heading.y)) continue;
      }
      return null;
    }
    return names.map(line => line.text).join('\n');
  } catch {
    return null;
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
