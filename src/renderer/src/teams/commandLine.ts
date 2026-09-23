/**
 * t-800a — turning what the operator typed into the argv C7 will execute.
 *
 * This is deliberately NOT a shell. There is no expansion, no globbing, no pipes, no `&&`, no
 * substitution: the sandbox receives an argv array, and every character the operator typed that is
 * not a separator ends up inside one of its elements. A string like `rm -rf $HOME` produces the
 * three literal tokens `rm`, `-rf`, `$HOME`, and the last one is a filename.
 *
 * Quotes are honoured for one reason only — a command line with a space in an argument (a path, a
 * `-c 'two words'`) is ordinary, and the alternative is an operator who thinks they passed one
 * argument and passed two. The UI shows the parsed tokens back for exactly that reason.
 */

export function splitCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;

  for (const char of input) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (/\s/.test(char)) {
      // An empty quoted argument ('' ) is a real argument; whitespace alone is not.
      if (started || current) { tokens.push(current); current = ''; started = false; }
      continue;
    }
    current += char;
  }
  if (started || current) tokens.push(current);
  return tokens;
}
