// Makes sense of what USD says about .usda text that it cannot read.

export interface UsdaError { text: string; line?: number; column?: number }

/**
 * @param error such as "file:12:1: parse error matching some::rule at 'text' in </World>",
 * with the rest of the line in quotes. Some errors come without the line and the column.
 * @param source gives the text that USD has read.
 */
export function explainUsdaError(error: string, source: () => string): UsdaError {
  const [, at, column, said, rest, path] = /^(?:[^\n]*?:(\d+):(\d+): )?([^\n]+?) at '([^\n]*)' in <([^>\n]*)>/.exec(error) ?? [];
  if (said === undefined) return { text: error.trim() || 'USD did not accept this.' };
  const place: { line?: number; column?: number } = at ? { line: +at, column: +column } : find(rest, source());
  const near = rest.trim().slice(0, 80);
  const where = place.line ? `Line ${place.line}` : path && path !== '/' ? `In ${path}` : 'Somewhere';
  const what = said.startsWith('parse error') ? near ? `USD did not expect “${near}” here` : 'something is missing here'
    : `${said.replace(/ \(at sub-part[^)]*\)/, '').replace(/[.:\s]+$/, '')}${near ? `, at “${near}”` : ''}`;
  return { text: `${where}: ${what}.`, ...place };
}

/** Where a piece of text is, if it is only there once. */
function find(piece: string, source: string) {
  const at = piece ? source.indexOf(piece) : -1;
  if (at < 0 || source.indexOf(piece, at + 1) >= 0) return {};
  const before = source.slice(0, at);
  return { line: before.split('\n').length, column: at - before.lastIndexOf('\n') };
}
