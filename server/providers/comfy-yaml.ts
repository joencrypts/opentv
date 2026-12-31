import { isMap, isSeq, parseDocument, visit } from 'yaml';
import { isFailureState, resultFields } from './comfy-transfer-errors.ts';

export function isYamlMetadata(
  text: string,
  isMetadata: (value: unknown) => boolean,
  isDiagnostic: (name: string, value: unknown) => boolean,
) {
  const doc = parseDocument(text, { logLevel: 'silent' });
  if (doc.errors.length || (!isMap(doc.contents) && !isSeq(doc.contents))) return false;
  if (!isMetadataTree(doc.toJS(), isMetadata, isDiagnostic)) return false;

  // Folding can hide a failure heading by joining it to a stack frame.
  // Recheck the first physical lines in their original fields, including
  // aliases and sequences. A prompt quoting an exception stays a prompt.
  let folded = false;
  visit(doc, {
    Scalar(key, node) {
      if (key === 'key' || node.type === 'BLOCK_LITERAL' || typeof node.value !== 'string' || !node.range) return;
      let source = text.slice(node.range[0], node.range[1]);
      if (!source.includes('\n')) return;
      if (node.type === 'BLOCK_FOLDED') source = source.slice(source.indexOf('\n') + 1);
      else if (node.type === 'QUOTE_SINGLE' || node.type === 'QUOTE_DOUBLE') source = source.slice(1, -1);
      const first = source.trimStart().split(/\r?\n/, 1)[0].trim();
      if (first && first !== node.value.trim()) {
        node.value = first;
        folded = true;
      }
    },
  });
  return !folded || isMetadataTree(doc.toJS(), isMetadata, isDiagnostic);
}

// ComfyUI sends { type, data } events and stores [type, data] in history.
// Require an exception payload so an ordinary label is not an error.
function isExecutionError(item: object) {
  const [type, data] = Array.isArray(item) ? item
    : ['type' in item && item.type, 'data' in item ? item.data : item];
  return type === 'execution_error' && data && typeof data === 'object'
    && ('exception_type' in data || 'exception_message' in data);
}

// JSONL and YAML can both wrap failed jobs inside objects or result lists.
// Only YAML treats a diagnostic heading as a mapping key.
export function isMetadataTree(
  root: unknown,
  isMetadata: (value: unknown) => boolean,
  isDiagnostic?: (name: string, value: unknown) => boolean,
) {
  if (!isMetadata(root)) return false;
  const pending: unknown[] = [root];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if (isExecutionError(item)) return false;
    const list = Array.isArray(item);
    if (!list && item !== root && !isMetadata(item)) return false;
    for (const [name, field] of Object.entries(item)) {
      if (!list && isDiagnostic?.(name, field)) return false;
      // A single result can carry the same failure heading as a list entry.
      // Keep numeric settings out of the text check, even for an HTTP-like value.
      if (resultFields.includes(name) && (typeof field === 'string' || Array.isArray(field))) {
        const results = Array.isArray(field) ? field : [field];
        if (results.some(isFailureState) || !isMetadata(field)) return false;
      }
      if (field && typeof field === 'object') pending.push(field);
    }
  }
  return true;
}
