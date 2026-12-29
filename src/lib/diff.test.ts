import { describe, expect, it } from 'vitest';
import { commentOn, parseDiff } from './diff';

const PATCH = `diff --git a/src/a b.ts b/src/a b.ts
index 1..2 100644
--- a/src/a b.ts\t
+++ b/src/a b.ts\t
@@ -10,3 +10,3 @@ function x() {
 keep\r
--- removed dashes
+++ added pluses
 end
\\ No newline at end of file
@@ -40 +40,2 @@
 last
+more
diff --git a/old name.md b/new.md
similarity index 100%
rename from old name.md
rename to new.md
diff --git a/pic x.png b/pic x.png
new file mode 100644
Binary files /dev/null and b/pic x.png differ
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
diff --git "a/q\\"\\303\\251.txt" "b/q\\"\\303\\251.txt"
new file mode 100644
--- /dev/null
+++ "b/q\\".txt"
@@ -0,0 +1 @@
+x
`;

describe('parseDiff', () => {
  const files = parseDiff(PATCH);
  it('reads each file, its state and its counts', () => {
    expect(files.map((f) => [f.path, f.status, f.add, f.del, f.binary, f.from])).toEqual([
      ['src/a b.ts', 'changed', 2, 1, false, undefined],
      ['new.md', 'renamed', 0, 0, false, 'old name.md'],
      ['pic x.png', 'added', 0, 0, true, undefined],
      ['gone.txt', 'deleted', 0, 2, false, undefined],
      ['q".txt', 'added', 1, 0, false, undefined],
    ]);
  });
  it('numbers lines by the hunk, also those that look like headers', () => {
    expect(files[0].hunks[0]).toEqual({
      header: 'function x() {',
      lines: [
        { kind: ' ', text: 'keep', old: 10, new: 10 },
        { kind: '-', text: '-- removed dashes', old: 11 },
        { kind: '+', text: '++ added pluses', new: 11 },
        { kind: ' ', text: 'end', old: 12, new: 12 },
      ],
    });
    expect(files[0].hunks[1].lines.at(-1)).toEqual({ kind: '+', text: 'more', new: 41 });
  });
  it('names the lines a comment is about', () => {
    const [a, b, c] = files[0].hunks[0].lines;
    expect(commentOn('a.ts', [a, b, c], ' Why? ')).toBe('a.ts:10-11: Why?\n\n keep\n--- removed dashes\n+++ added pluses');
    expect(commentOn('a.ts', [b], 'Keep it')).toBe('a.ts:11 (removed): Keep it\n\n--- removed dashes');
    expect(commentOn('a.ts', Array(50).fill(a), 'x').endsWith('\n(10 more lines)')).toBe(true);
  });
});
