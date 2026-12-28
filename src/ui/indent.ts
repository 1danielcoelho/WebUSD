/**
 * How much the next line of a piece of Python is indented by, or null if it is complete:
 * after a colon, inside of brackets, and until a block ends with an empty line.
 */
export function nextIndent(code: string): number | null {
  // Strings and comments may contain anything.
  const bare = code.replace(/('''|""")[^]*?(\1|$)|'(\\.|[^'\\\n])*'|"(\\.|[^"\\\n])*"|#.*/g, (s) =>
    /^('''|""")/.test(s) && (s.length < 6 || !s.endsWith(s.slice(0, 3))) ? '(' : '');
  const line = bare.split('\n').at(-1)!;
  const indent = line.length - line.trimStart().length;
  const open = (bare.match(/[([{]/g)?.length ?? 0) - (bare.match(/[)\]}]/g)?.length ?? 0);
  if (/:\s*$/.test(line)) return indent + 4;
  if (open > 0 || line.endsWith('\\') || (indent && line.trim())) return indent;
  return null;
}
