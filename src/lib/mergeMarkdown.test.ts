import { describe, expect, it } from 'vitest';
import { mergeable, mergeMarkdown } from './mergeMarkdown';

const original = '\nTitle\n=====\nIntro with\ntwo lines\n* one\n* two __bold__\n* three\n\n```sh\nrun\n```\nEnd  \n\n\n';
const plain = '# Title\n\nIntro with\ntwo lines\n\n- one\n- two **bold**\n- three\n\n```sh\nrun\n```\n\nEnd\n';

describe('mergeMarkdown', () => {
  it('leaves an unedited file as it was', () => {
    expect(mergeable(original, plain)).toBe(true);
    expect(mergeMarkdown(original, plain, plain)).toBe(original);
  });
  it('changes only the edited block', () => {
    expect(mergeMarkdown(original, plain, plain.replace('two lines', '2 lines'))).toBe(original.replace('two lines', '2 lines'));
    expect(mergeMarkdown(original, plain, plain.replace('- three', '- 3'))).toBe(original.replace('* three', '* 3'));
  });
  it('adds and removes list items with the file’s own bullet', () => {
    expect(mergeMarkdown(original, plain, plain.replace('- two', '- new\n- two'))).toBe(original.replace('* two', '* new\n* two'));
    expect(mergeMarkdown(original, plain, plain.replace('- one\n', ''))).toBe(original.replace('two lines\n* one\n', 'two lines\n\n'));
  });
  it('drops escapes that change nothing, and keeps the others', () => {
    expect(mergeMarkdown('a\n', 'a\n', 'See @docs/my\\_file.md\n')).toBe('See @docs/my_file.md\n');
    expect(mergeMarkdown('a\n', 'a\n', 'not \\*bold\\* here\n')).toMatch(/not \\\*bold\*|not \*bold\\\*/);
  });
  it('fills and empties a file', () => {
    expect(mergeMarkdown('', '', '# Hi\n')).toBe('# Hi\n');
    expect(mergeMarkdown('a\n', 'a\n', '\n')).toBe('');
  });
  it('refuses a file whose blocks the editor drops', () => {
    expect(mergeable('[a][x]\n\n[x]: https://a.b\n', '[a](https://a.b)\n')).toBe(false);
  });
});
