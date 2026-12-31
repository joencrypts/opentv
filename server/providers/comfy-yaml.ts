import { isMap, isScalar, isSeq, parseDocument, visit } from 'yaml';

export function isYamlMetadata(
  text: string,
  isMetadata: (value: unknown) => boolean,
  isDiagnostic: (name: string, value: unknown) => boolean,
) {
  const doc = parseDocument(text, { logLevel: 'silent' });
  if (doc.errors.length || (!isMap(doc.contents) && !isSeq(doc.contents))) return false;

  // YAML folds indented stack frames into the exception message. Check the
  // original first line with its key, never lines inside a prompt on their own.
  let failed = false;
  visit(doc, {
    Pair(_, { key, value }) {
      if (!isScalar(key) || !isScalar(value) || typeof value.value !== 'string' || !value.range) return;
      if (value.type !== 'PLAIN' && value.type !== 'BLOCK_FOLDED') return;
      const source = text.slice(value.range[0], value.range[1]);
      if (!/[\r\n]/.test(source)) return;
      const lines = source.split(/\r?\n/, 2);
      const first = value.type === 'BLOCK_FOLDED' ? lines[1] : lines[0];
      if (first && isDiagnostic(String(key.value), first.trim())) {
        failed = true;
        return visit.BREAK;
      }
    },
  });
  if (failed) return false;

  // Check decoded mappings so aliases, false flags and empty collections
  // have the same meaning in nested job reports as at the document root.
  const root = doc.toJS();
  const pending: unknown[] = [root];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    const list = Array.isArray(item);
    if ((!list || item === root) && !isMetadata(item)) return false;
    for (const [name, field] of Object.entries(item)) {
      if (!list && isDiagnostic(name, field)) return false;
      if (field && typeof field === 'object') pending.push(field);
    }
  }
  return true;
}
