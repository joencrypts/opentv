import { diagnosticFields, isFailedFlag, isFailureState, resultFields } from './comfy-transfer-errors.ts';

// Decode once, after parsing tags. A numeric reference can be a line
// break in a diagnostic, but an escaped tag must never become markup.
function decodeReferences(text: string) {
  return text.replace(/&#(x[\da-fA-F]+|\d+);/g, (ref, digits: string) => {
    const code = digits.startsWith('x') ? parseInt(digits.slice(1), 16) : Number(digits);
    return code <= 0x10ffff ? String.fromCodePoint(code) : ref;
  }).trim();
}

// Accept only a single, balanced metadata tree. A closing root tag alone
// doesn't distinguish a complete document from a broken nested element.
export function isXmlMetadata(text: string, isFailureHeading: (text: string, field?: 'status') => boolean) {
  const localName = (name: string) => name.slice(name.lastIndexOf(':') + 1);

  function isFailure(field: string, value: string) {
    field = field.toLowerCase();
    value = decodeReferences(value);
    if (field === 'failed') return isFailedFlag(value);
    if (resultFields.includes(field)) return isFailureState(value) || isFailureHeading(value);
    if (diagnosticFields.includes(field)) return isFailureHeading(value);
    // Keep numbers from fields such as width and seed out of the status check.
    if (/^(?:status|status_str|status_?code|code)$/i.test(field)) return isFailureHeading(value, 'status');
    const disabled = /^(?:false|0)$/i.test(value);
    if (/^errors?$/i.test(field)) return !!value && !disabled;
    return /^(?:success|ok)$/i.test(field) && disabled;
  }

  const xml = text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data?: string) =>
    data?.replaceAll('&', '&amp;').replaceAll('<', '&lt;') ?? '').trim().replace(/^<\?xml\s[^>]*\?>\s*/i, '');
  const tag = /<(\/?)([a-z_:][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/iy;
  const stack: string[] = [];
  let start = 0;
  while (start < xml.length) {
    const next = xml.indexOf('<', start);
    if (next < 0 || (!stack.length && next !== 0)) return false;
    const value = xml.slice(start, next);
    const field = localName(stack.at(-1) ?? '');
    if (isFailure(field, value)) return false;
    tag.lastIndex = next;
    const match = tag.exec(xml);
    if (!match) return false;
    const [, closing, name, attributes, empty] = match;
    if (closing) {
      if (attributes || empty || stack.pop() !== name) return false;
    } else {
      // Match storage errors and SOAP or XML-RPC faults by local name. Keep the full
      // name on the stack so opening and closing prefixes still have to match.
      const local = localName(name);
      if (/^(?:html|errors?)$/i.test(local)) return false;
      if (/^fault$/i.test(local) && (!stack.length || /^(?:body|methodResponse)$/i.test(field))) return false;
      // Consume complete quoted values so an example inside a prompt isn't another attribute.
      for (const [, key, value] of attributes.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
        if (!key.startsWith('xmlns:') && isFailure(localName(key), value.slice(1, -1))) return false;
      }
      if (!empty) stack.push(name);
    }
    start = tag.lastIndex;
  }
  return !!xml && !stack.length;
}
