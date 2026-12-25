/**
 * The code point ranges the server strips from both ends of every text value it
 * receives: all Unicode white space, NUL, and the invisible characters that text
 * pasted from a web page or a chat can carry (no-break space, soft hyphen,
 * zero-width space and joiners, left-to-right and right-to-left marks, the
 * Arabic letter mark, the ideographic space, the byte order mark and the rest
 * of the set GetPayIn trims).
 *
 * A plain `String.prototype.trim` misses several of them, and a value that is
 * signed untrimmed then fails verification.
 */
const TRIMMED_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x0000],
  [0x0009, 0x000d],
  [0x0020, 0x0020],
  [0x0085, 0x0085],
  [0x00a0, 0x00a0],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x1680, 0x1680],
  [0x17b4, 0x17b5],
  [0x180e, 0x180e],
  [0x2000, 0x200f],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x2065],
  [0x206a, 0x206f],
  [0x2800, 0x2800],
  [0x3000, 0x3000],
  [0x3164, 0x3164],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0x1d159, 0x1d159],
  [0x1d173, 0x1d17a],
  [0xe0020, 0xe0020],
];

function isTrimmed(codePoint: number): boolean {
  return TRIMMED_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);
}

/**
 * Trim a text value exactly as the server does before it checks a signature, so
 * the value you sign is the value it verifies.
 *
 * This applies to every text input except `return_state`. A value that is empty
 * after trimming signs as empty. Characters
 * are read as whole code points, so a character outside the Basic Multilingual
 * Plane is never cut in half.
 */
export function serverTrim(value: string): string {
  const characters = Array.from(value);
  let start = 0;
  let end = characters.length;

  while (start < end && isTrimmed(characters[start]!.codePointAt(0)!)) {
    start++;
  }

  while (end > start && isTrimmed(characters[end - 1]!.codePointAt(0)!)) {
    end--;
  }

  return characters.slice(start, end).join('');
}

/**
 * Upper-case ASCII letters only, as GetPayIn does. A locale-aware
 * `toUpperCase` would also change letters such as `ß` or `ı`, which the server
 * leaves alone.
 */
export function asciiUpperCase(value: string): string {
  return value.replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}
